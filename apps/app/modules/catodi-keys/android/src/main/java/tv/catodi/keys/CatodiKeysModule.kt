package tv.catodi.keys

import android.content.Context
import android.hardware.display.DisplayManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaCodecList
import android.os.Build
import android.view.Display
import android.provider.Settings
import android.view.KeyEvent
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

// src/keys.ts: a phone's or tablet's hardware keyboard in the player. While `active` this invisible view holds the
// focus and hands every key without Ctrl, Alt or Meta to JS, named as the web's KeyboardEvent.key ("ArrowLeft", " ",
// "k", "?"); Back and every other key go on as before. Android TV keeps its remote's own path (the player never
// mounts this there).
class CatodiKeysModule : Module() {
  // The player's fullscreen (src/Video.tsx useFullscreen): wanted while the player is open, and the window's own
  // cutout mode from before, put back on close.
  private var immersive = false
  private var cutoutBefore: Int? = null

  // Both system bars hidden, back for a moment on a swipe from the edge; the picture also under the camera cutout.
  // Off shows the bars and puts the cutout mode back. Applied again when the app comes back to the foreground (the
  // system shows the bars while it is away); JS also calls it again after a rotation and picture in picture.
  private fun applyImmersive() {
    val window = appContext.currentActivity?.window ?: return
    val bars = WindowCompat.getInsetsController(window, window.decorView)
    if (immersive) {
      bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      bars.hide(WindowInsetsCompat.Type.systemBars())
    } else bars.show(WindowInsetsCompat.Type.systemBars())
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
    val attrs = window.attributes
    if (immersive) {
      if (cutoutBefore == null) cutoutBefore = attrs.layoutInDisplayCutoutMode
      attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
    } else {
      attrs.layoutInDisplayCutoutMode = cutoutBefore ?: return
      cutoutBefore = null
    }
    window.attributes = attrs
  }

  override fun definition() = ModuleDefinition {
    Name("CatodiKeys")

    AsyncFunction("immersive") { on: Boolean ->
      immersive = on
      applyImmersive()
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground { if (immersive) applyImmersive() }

    // src/probe.ts androidAV: what this device's decoders take, asked instead of written from the vendor pages (ATV-11:
    // an emulated TV took the HEVC Main 10 HDR10 4K the pages promise and ExoPlayer could not open it). Every decoder's
    // video type with its profile/level pairs and whether it takes 4K and 1080p at 24 fps; the audio types any decoder
    // takes; the Dolby formats the output passes through as a bitstream (ExoPlayer's passthrough); the screen's HDR.
    Function("codecs") {
      val video = mutableListOf<Map<String, Any>>()
      val audio = mutableSetOf<String>()
      for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
        if (info.isEncoder) continue
        for (type in info.supportedTypes) {
          val caps = try { info.getCapabilitiesForType(type) } catch (e: IllegalArgumentException) { continue }
          val mime = type.lowercase()
          if (mime.startsWith("audio/")) audio.add(mime)
          val v = caps.videoCapabilities ?: continue
          video.add(
            mapOf(
              "type" to mime,
              "profiles" to caps.profileLevels.map { listOf(it.profile, it.level) },
              "uhd" to v.areSizeAndRateSupported(3840, 2160, 24.0),
              "fhd" to v.areSizeAndRateSupported(1920, 1080, 24.0),
            )
          )
        }
      }
      val passthrough = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build()
        listOf("ac3" to AudioFormat.ENCODING_AC3, "eac3" to AudioFormat.ENCODING_E_AC3).filter { (_, encoding) ->
          val format = AudioFormat.Builder().setEncoding(encoding).setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_OUT_5POINT1).build()
          AudioTrack.isDirectPlaybackSupported(format, attrs)
        }.map { it.first }
      } else emptyList()
      val display = appContext.reactContext?.getSystemService(DisplayManager::class.java)?.getDisplay(Display.DEFAULT_DISPLAY)
      @Suppress("DEPRECATION")
      val hdr = display?.hdrCapabilities?.supportedHdrTypes?.toList()?.mapNotNull {
        when (it) {
          Display.HdrCapabilities.HDR_TYPE_HDR10 -> "hdr10"
          Display.HdrCapabilities.HDR_TYPE_HLG -> "hlg"
          else -> null
        }
      } ?: emptyList()
      mapOf("video" to video, "audio" to audio.toList(), "passthrough" to passthrough, "hdr" to hdr)
    }

    // src/report.ts: the app's versionName and versionCode, sent with every playback start so a playback report
    // names the exact build.
    Function("build") {
      val context = appContext.reactContext ?: return@Function mapOf("version" to "", "build" to "")
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
      mapOf("version" to (info.versionName ?: ""), "build" to code.toString())
    }

    // The player's brightness swipe (src/brightness.ts): this window's brightness 0–1 (the system's while the window
    // sets none); a value below 0 hands it back to the system.
    AsyncFunction("brightness") {
      val window = appContext.currentActivity?.window ?: return@AsyncFunction 0.5
      val own = window.attributes.screenBrightness
      if (own >= 0) own.toDouble()
      else Settings.System.getInt(window.context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128).div(255.0).coerceAtMost(1.0)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setBrightness") { value: Double ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      window.attributes = window.attributes.apply {
        screenBrightness =
          if (value < 0) WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE else value.coerceIn(0.01, 1.0).toFloat()
      }
    }.runOnQueue(Queues.MAIN)

    View(KeyCatcherView::class) {
      Events("onKey")

      Prop("active") { view: KeyCatcherView, active: Boolean ->
        view.setActive(active)
      }
    }
  }
}

class KeyCatcherView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onKey by EventDispatcher()
  private var active = true

  init {
    isFocusable = true
    isFocusableInTouchMode = true
  }

  fun setActive(on: Boolean) {
    active = on
    claim()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    claim()
  }

  // A menu's text field takes the focus while it is open (the player turns `active` off meanwhile).
  private fun claim() {
    post { if (active && isAttachedToWindow) requestFocus() }
  }

  private fun name(event: KeyEvent): String? {
    if (!active || event.isCtrlPressed || event.isAltPressed || event.isMetaPressed) return null
    return when (event.keyCode) {
      KeyEvent.KEYCODE_DPAD_LEFT -> "ArrowLeft"
      KeyEvent.KEYCODE_DPAD_RIGHT -> "ArrowRight"
      KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
      KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
      KeyEvent.KEYCODE_PAGE_UP -> "PageUp"
      KeyEvent.KEYCODE_PAGE_DOWN -> "PageDown"
      KeyEvent.KEYCODE_SPACE -> " "
      KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_ESCAPE -> null
      else -> event.unicodeChar.takeIf { it > 0 && !Character.isISOControl(it) }?.let { String(Character.toChars(it)) }
    }
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    val key = name(event) ?: return super.onKeyDown(keyCode, event)
    onKey(mapOf("key" to key))
    return true
  }

  override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
    if (name(event) != null) true else super.onKeyUp(keyCode, event)
}
