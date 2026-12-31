// Why the app's last process ended, for the next start to report (principle 3). A cast's next-track hand-over runs in
// this process (src/cast.ts): when Android ends it or it crashes, the speaker stops after its last track and nothing
// says why. Android 11+ keeps the reason (ApplicationExitInfo); a crash's stack is written here as it happens.
package tv.catodi.cast

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import java.io.File

object ExitReport {
  private const val PREFS = "catodi-cast"
  private const val CASTING = "casting"
  private const val REPORTED = "exit-reported"
  private const val CRASH_FILE = "last-crash.txt"
  private const val STACK_MAX = 6000

  private var installed = false
  /** Whether the process before this one had a cast running, read once before this one changes it. */
  private var castingBefore: Boolean? = null

  /** Keeps a crash's stack on disk, synchronously, then lets the previous handler end the process as before. */
  fun install(context: Context) {
    if (castingBefore == null) {
      castingBefore = prefs(context).getBoolean(CASTING, false)
      // Told once: this process casts nothing yet, and its own end must not count as the last one's cast.
      if (castingBefore == true) casting(context, false)
    }
    if (installed) return
    installed = true
    val file = File(context.filesDir, CRASH_FILE)
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, e ->
      runCatching { file.writeText("${System.currentTimeMillis()} ${thread.name}: ${e.stackTraceToString().take(STACK_MAX)}") }
      previous?.uncaughtException(thread, e)
    }
  }

  /**
   * True exactly while the cast service runs (CastService.kt): a swipe ends the service but not the process, which
   * Android then clears like any idle app, days later maybe. commit, not apply: the process may end right after.
   */
  fun casting(context: Context, on: Boolean) {
    prefs(context).edit().putBoolean(CASTING, on).commit()
  }

  /** The last exit not yet reported, once; null when there is none. */
  fun take(context: Context): Map<String, Any?>? {
    val p = prefs(context)
    val crash = File(context.filesDir, CRASH_FILE)
    val stack = crash.takeIf { it.exists() }?.let { runCatching { it.readText() }.getOrNull() }
    crash.delete()
    var out: Map<String, Any?>? = stack?.let { mapOf("stack" to it) }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val am = context.getSystemService(ActivityManager::class.java)
      val last = runCatching { am.getHistoricalProcessExitReasons(context.packageName, 0, 1).firstOrNull() }.getOrNull()
      if (last != null && last.timestamp > p.getLong(REPORTED, 0)) {
        p.edit().putLong(REPORTED, last.timestamp).apply()
        out = mapOf(
          "reason" to last.reason,
          "description" to last.description,
          "importance" to last.importance,
          // The exit status or signal: a memory kill on a device without LMK reporting is SIGNALED with 9 (SIGKILL).
          "status" to last.status,
          "lmkReported" to ActivityManager.isLowMemoryKillReportSupported(),
          "at" to last.timestamp.toDouble(),
          "stack" to stack,
        )
      }
    }
    return out?.plus("casting" to (castingBefore == true))
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
