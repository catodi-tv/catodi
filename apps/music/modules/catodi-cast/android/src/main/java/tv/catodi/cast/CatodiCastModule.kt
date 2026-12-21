// Casting with the screen off for Catodi Music (src/cast-native.ts). `show` starts or updates the cast service
// (CastService.kt, wake and Wi-Fi locks) and a headless JS task; `stop` ends both. `sleep` is the cast's clock: React
// Native fires JS timers on Choreographer frames (JavaTimerManager), which stop with the screen off even while a headless
// task runs, so the cast's polls and its next-track hand-over (src/cast.ts) wait on a main-looper Handler instead.
// `setRemoteVolume` puts the speaker's volume on the session, so the hardware keys move the speaker.
package tv.catodi.cast

import android.content.Context
import android.content.Intent
import android.media.VolumeProvider
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class ShowInfo : Record {
  @Field val title: String = ""
  @Field val text: String = ""
  @Field val album: String? = null
  @Field val artUrl: String? = null
  @Field val playing: Boolean = false
  @Field val positionMs: Double? = null
  @Field val durationMs: Double? = null
  /** play, pause, previous, next and channel, translated. */
  @Field val labels: Map<String, String> = emptyMap()
}

/** The JS side registers this task (src/cast-native.ts); it never ends by itself. */
private const val KEEP_AWAKE_TASK = "CatodiCastKeepAwake"

class CatodiCastModule : Module() {
  // Kept from OnCreate: by OnDestroy the React context may be gone, and stopAll must still stop the service.
  private var app: Context? = null
  private val context: Context get() = app ?: requireNotNull(appContext.reactContext).applicationContext.also { app = it }
  private val main = Handler(Looper.getMainLooper())
  private var task: Int? = null
  private var provider: VolumeProvider? = null

  private fun tasks() = (appContext.reactContext as? ReactContext)?.let { HeadlessJsTaskContext.getInstance(it) }

  /** Main thread. */
  private fun keepAwake() {
    val t = tasks() ?: return
    if (task?.let(t::isTaskRunning) == true) return
    task = t.startTask(HeadlessJsTaskConfig(KEEP_AWAKE_TASK, Arguments.createMap(), 0, true))
  }

  /** Main thread. */
  private fun stopAll() {
    task?.let { id -> tasks()?.takeIf { it.isTaskRunning(id) }?.finishTask(id) }
    task = null
    provider = null
    CastService.volumeProvider = null
    CastService.next = null
    CastService.live = null
    runCatching { ExitReport.casting(context, false) }
    runCatching { context.stopService(Intent(context, CastService::class.java)) }
  }

  override fun definition() = ModuleDefinition {
    Name("CatodiCast")
    Events("onAction", "onVolume")

    OnCreate {
      app = appContext.reactContext?.applicationContext
      app?.let(ExitReport::install)
      CastService.onAction = { action -> sendEvent("onAction", mapOf("action" to action)) }
    }
    OnDestroy {
      CastService.onAction = null
      main.post { stopAll() }
    }

    // Rejects when the service could not start (Android 12+ refuses a foreground service started from the background):
    // JS reports it (cast-remote.ts `report`) instead of the cast silently losing what keeps the process going.
    AsyncFunction("show") { info: ShowInfo, promise: Promise ->
      val s = Shown(
        info.title.take(200), info.text.take(200), info.album?.take(200), info.artUrl?.takeIf { it.length < 2048 },
        info.playing, info.durationMs?.toLong() ?: -1L, info.positionMs?.toLong() ?: -1L, info.labels,
      )
      main.post {
        val live = CastService.live
        if (live != null) live.show(s)
        else {
          CastService.next = s
          ExitReport.casting(context, true)
          // Only from the foreground (Android 12+): the cast starts from a tap in the app, and a remote that takes over
          // keeps the running service (cast-remote.ts `handOver`) instead of stopping and starting it again.
          val failed = runCatching {
            val intent = Intent(context, CastService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
          }.exceptionOrNull()
          if (failed != null) {
            keepAwake()
            promise.reject("ERR_CAST_SERVICE", "${failed.javaClass.simpleName}: ${failed.message}", failed)
            return@post
          }
        }
        keepAwake()
        promise.resolve(null)
      }
    }

    AsyncFunction("stop") { main.post { stopAll() } }

    // Resolves after `ms` (at most a day); the resolution reaches JS through the call invoker, not a frame callback.
    // A cleared JS timer just ignores it (cast-remote.ts nativeTimers).
    AsyncFunction("sleep") { ms: Double, promise: Promise ->
      main.postDelayed({ promise.resolve(null) }, ms.toLong().coerceIn(0L, 86_400_000L))
    }

    // Why the process before this one ended (ExitReport.kt), once; null when nothing is new.
    AsyncFunction("lastExit") { ExitReport.take(context) }

    // 0-100, absolute; null gives the keys back to the phone. Each press is one "adjust", a drag on the system's
    // volume panel a "set"; JS answers with the speaker's new volume (`setRemoteVolume` again).
    AsyncFunction("setRemoteVolume") { volume: Int? ->
      main.post {
        if (volume == null) {
          provider = null
          CastService.volumeProvider = null
          return@post
        }
        val v = volume.coerceIn(0, 100)
        val p = provider ?: object : VolumeProvider(VOLUME_CONTROL_ABSOLUTE, 100, v) {
          override fun onAdjustVolume(direction: Int) {
            // 0 only shows the panel: nothing to send.
            if (direction != 0) sendEvent("onVolume", mapOf("kind" to "adjust", "direction" to if (direction > 0) 1 else -1))
          }
          override fun onSetVolumeTo(volume: Int) {
            sendEvent("onVolume", mapOf("kind" to "set", "volume" to volume.coerceIn(0, 100)))
          }
        }.also { provider = it }
        p.currentVolume = v
        CastService.volumeProvider = p
      }
    }
  }
}
