package tv.catodi.cast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.MediaMetadata
import android.media.VolumeProvider
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import java.net.HttpURLConnection
import java.net.URL

/** What the notification and the lock screen show; `labels` come translated from JS (packages/i18n). */
data class Shown(
  val title: String,
  val text: String,
  val album: String?,
  val artUrl: String?,
  val playing: Boolean,
  val durationMs: Long,
  val positionMs: Long,
  val labels: Map<String, String>,
  /** `SystemClock.elapsedRealtime()` of `positionMs`. */
  val at: Long = SystemClock.elapsedRealtime(),
)

/**
 * Keeps a cast going with the screen off. The phone does not play the music, it drives the speaker from JS
 * (src/cast.ts): its polls and the next track's hand-over run on JS timers, which React Native stops while the app is
 * in the background unless a headless task runs (the module starts one, for the whole cast). So while a cast runs this
 * service holds the process in the foreground (type connectedDevice) and, while the speaker plays, a partial wake lock
 * so the timers keep firing and a Wi-Fi lock so the radio does not doze (`awake`). Its media session is the lock screen's and the notification's while casting: the buttons
 * go to JS as `onAction`, and with a remote `VolumeProvider` (`volumeProvider`) the hardware volume keys move the
 * speaker. Swiping the app away ends it (`stopWithTask`); the speaker plays on what it has.
 */
class CastService : Service() {
  companion object {
    private const val CHANNEL = "catodi-cast"
    private const val NOTIFICATION_ID = 0x4361 // "Ca"
    private const val ACTION_MEDIA = "tv.catodi.cast.MEDIA"
    private const val EXTRA_ACTION = "action"
    /** Covers are fetched for the notification up to this size (a signed 640 px JPEG is far smaller). */
    private const val ART_MAX = 2 * 1024 * 1024
    /**
     * The locks stay this long after the speaker stops playing: a hand-over to the next track passes through stopped,
     * and a play pressed while paused needs the CPU and the radio until the speaker says it plays.
     */
    private const val IDLE_MS = 30_000L

    /** Set by the module while it lives; called on the main thread. */
    @Volatile var onAction: ((String) -> Unit)? = null

    /** What the next start shows (main thread). */
    var next: Shown? = null

    /**
     * The running service (main thread): updates go to it in place, a second start from the background is refused.
     * The module clears it when it stops the service, so a cast started right after starts a new one.
     */
    var live: CastService? = null

    /**
     * Set while the hardware keys should move the speaker: the session takes it at once (`setPlaybackToRemote`), null
     * gives the keys back to the phone (`setPlaybackToLocal`). Main thread.
     */
    var volumeProvider: VolumeProvider? = null
      set(p) {
        field = p
        live?.session?.let { applyVolume(it, p) }
      }

    private fun applyVolume(s: MediaSession, p: VolumeProvider?) {
      if (p != null) s.setPlaybackToRemote(p)
      else s.setPlaybackToLocal(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
    }
  }

  private var shown: Shown? = null
  private var art: Pair<String, Bitmap?>? = null
  private val main = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null
  private var session: MediaSession? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_MEDIA) {
      intent.getStringExtra(EXTRA_ACTION)?.let { act(it) }
      return START_NOT_STICKY
    }
    shown = next ?: shown
    val notification = render()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    awake(shown?.playing == true)
    live = this
    ExitReport.casting(this, true)
    // Not sticky: if the system kills the process, the JS that drives the cast is gone too.
    return START_NOT_STICKY
  }

  /** A new track, play or pause: the notification and the session follow (main thread). */
  fun show(s: Shown) {
    shown = s
    awake(s.playing)
    getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, render())
  }

  private val idle = Runnable { releaseLocks() }

  /**
   * The locks while the speaker plays, and `IDLE_MS` after (a pause, the queue's end): a paused cast does not keep the
   * phone awake. The JS timers need the headless task, not the locks: with the CPU awake again (a button, the screen)
   * they fire as before.
   */
  private fun awake(playing: Boolean) {
    main.removeCallbacks(idle)
    holdLocks()
    if (!playing) main.postDelayed(idle, IDLE_MS)
  }

  /** A button: one that may start the speaker wakes the phone until it does (or `IDLE_MS` pass). */
  private fun act(action: String) {
    if (action != "pause" && shown?.playing != true) awake(false)
    onAction?.invoke(action)
  }

  private fun releaseLocks() {
    wakeLock?.takeIf { it.isHeld }?.release()
    wifiLock?.takeIf { it.isHeld }?.release()
    wakeLock = null
    wifiLock = null
  }

  private fun holdLocks() {
    if (wakeLock == null) {
      wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "catodi:cast")
        .apply { setReferenceCounted(false); acquire() }
    }
    if (wifiLock == null) {
      @Suppress("DEPRECATION") // HIGH_PERF still keeps the radio out of power save with the screen off
      wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
        .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "catodi:cast")
        .apply { setReferenceCounted(false); acquire() }
    }
  }

  private fun render(): Notification {
    val s = shown ?: Shown("", "", null, null, false, -1, -1, emptyMap())
    val cover = cover(s.artUrl)
    return build(s, cover, updateSession(s, cover))
  }

  /** The cover from the cache, or null while it is being fetched (the notification is posted again then). */
  private fun cover(url: String?): Bitmap? {
    if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return null
    art?.let { (u, b) -> if (u == url) return b }
    art = url to null
    Thread {
      val bitmap = runCatching {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 5000
        c.readTimeout = 5000
        c.instanceFollowRedirects = false
        try {
          if (c.responseCode != 200 || c.contentLengthLong > ART_MAX) null
          else c.inputStream.use { input -> input.readCapped(ART_MAX)?.let { BitmapFactory.decodeByteArray(it, 0, it.size) } }
        } finally {
          c.disconnect()
        }
      }.getOrNull()
      main.post {
        if (art?.first == url) {
          art = url to bitmap
          if (bitmap != null && live === this) show(shown ?: return@post)
        }
      }
    }.apply { isDaemon = true }.start()
    return null
  }

  private fun java.io.InputStream.readCapped(max: Int): ByteArray? {
    val out = java.io.ByteArrayOutputStream()
    val buf = ByteArray(16 * 1024)
    while (true) {
      val n = read(buf)
      if (n < 0) return out.toByteArray()
      if (out.size() + n > max) return null
      out.write(buf, 0, n)
    }
  }

  /** The session the lock screen, the notification and headsets talk to; its callbacks go to JS. */
  private fun updateSession(info: Shown, cover: Bitmap?): MediaSession.Token {
    val s = session ?: MediaSession(this, "catodi-cast").apply {
      setCallback(object : MediaSession.Callback() {
        override fun onPlay() { act("play") }
        override fun onPause() { act("pause") }
        override fun onSkipToNext() { act("next") }
        override fun onSkipToPrevious() { act("previous") }
      })
      isActive = true
      session = this
      applyVolume(this, volumeProvider)
    }
    val meta = MediaMetadata.Builder()
      .putString(MediaMetadata.METADATA_KEY_TITLE, info.title)
      .putString(MediaMetadata.METADATA_KEY_ARTIST, info.text)
    info.album?.let { meta.putString(MediaMetadata.METADATA_KEY_ALBUM, it) }
    if (info.durationMs > 0) meta.putLong(MediaMetadata.METADATA_KEY_DURATION, info.durationMs)
    cover?.let { meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
    s.setMetadata(meta.build())
    // PLAYING while the speaker plays: Android sends the volume keys only to a session whose playback is active.
    // The position moves on by itself (the system extrapolates from `at`). ponytail: no seeking from the bar.
    s.setPlaybackState(
      PlaybackState.Builder()
        .setActions(
          PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS,
        )
        .setState(
          if (info.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
          if (info.positionMs >= 0) info.positionMs else PlaybackState.PLAYBACK_POSITION_UNKNOWN,
          if (info.playing) 1f else 0f,
          info.at,
        )
        .build(),
    )
    return s.sessionToken
  }

  override fun onDestroy() {
    if (live === this) live = null
    ExitReport.casting(this, false)
    main.removeCallbacksAndMessages(null)
    session?.release()
    session = null
    releaseLocks()
    super.onDestroy()
  }

  private fun action(name: String, icon: Int, label: String, request: Int): Notification.Action {
    val intent = Intent(this, CastService::class.java).setAction(ACTION_MEDIA).putExtra(EXTRA_ACTION, name)
    val pending = PendingIntent.getService(this, request, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    return Notification.Action.Builder(Icon.createWithResource(this, icon), label, pending).build()
  }

  private fun build(s: Shown, cover: Bitmap?, token: MediaSession.Token): Notification {
    val label = { k: String -> s.labels[k] ?: k }
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(NotificationManager::class.java)
      if (manager.getNotificationChannel(CHANNEL) == null) {
        manager.createNotificationChannel(
          NotificationChannel(CHANNEL, label("channel"), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
        )
      }
      Notification.Builder(this, CHANNEL)
    } else {
      @Suppress("DEPRECATION") Notification.Builder(this)
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    return builder
      .setSmallIcon(if (s.playing) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause)
      .setContentTitle(s.title)
      .setContentText(s.text)
      .setSubText(s.album)
      .setLargeIcon(cover)
      .setContentIntent(open)
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_TRANSPORT)
      .setVisibility(Notification.VISIBILITY_PUBLIC) // controls on the lock screen
      .addAction(action("previous", android.R.drawable.ic_media_previous, label("previous"), 1))
      .addAction(
        if (s.playing) action("pause", android.R.drawable.ic_media_pause, label("pause"), 2)
        else action("play", android.R.drawable.ic_media_play, label("play"), 2),
      )
      .addAction(action("next", android.R.drawable.ic_media_next, label("next"), 3))
      .setStyle(Notification.MediaStyle().setMediaSession(token).setShowActionsInCompactView(0, 1, 2))
      .build()
  }
}
