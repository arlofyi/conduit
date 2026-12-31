package expo.modules.bgwatch

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Build
import android.provider.Settings

/**
 * The Android channels Conduit's alerts are posted on, and what the phone will do with them.
 *
 * Android fixes a channel's sound and vibration when it is created: from then on only the person
 * can change them. So a change to either here needs a NEW id, with the old one in [RETIRED].
 * Vibration has to be asked for: a channel's default is none (NotificationChannel
 * .mVibrationEnabled), and then the phone vibrates only when its ringer is on vibrate. The
 * channels before 0.65 never asked, so every alert was still.
 */
object AlertChannels {
  /** WatchNotification.channel -> channel id */
  const val NEEDS = "alert_needs_you"
  const val FAILED = "alert_failed"
  const val FINISHED = "alert_finished"
  const val STATUS = "alert_status"
  /** the permanent notification's: never a sound, at the bottom of the list */
  const val WATCH = "bg_watch"

  private val RETIRED = listOf("agent_needs_you", "agent_finished", "agent_finished_alert", "agent_status")

  /** A pulse pattern per kind (wait, buzz, wait, buzz ... ms), so they can be told apart in a pocket. */
  private val NEEDS_PULSES = longArrayOf(0, 250, 150, 250)
  private val FAILED_PULSES = longArrayOf(0, 500, 200, 500)
  private val FINISHED_PULSES = longArrayOf(0, 300)

  /** The rules' word for a channel ("needs" | "failed" | "finished" | "status") -> its id. */
  fun idOf(kind: String): String = when (kind) {
    "needs" -> NEEDS
    "failed" -> FAILED
    "status" -> STATUS
    else -> FINISHED
  }

  fun ensure(nm: NotificationManager) {
    if (Build.VERSION.SDK_INT < 26) return
    alerting(nm, NEEDS, "Agent needs you", "An agent asks a question or needs a permission", NEEDS_PULSES)
    alerting(nm, FAILED, "Agent failed", "An agent's turn or a chat's reply ended on an error", FAILED_PULSES)
    alerting(nm, FINISHED, "Agent finished", "An agent or a chat finished what it was doing", FINISHED_PULSES)
    alerting(
      nm,
      STATUS,
      "Sessions stopped, computer unreachable",
      "A running session was stopped, or your computer has been out of reach for a while",
      FINISHED_PULSES,
    )
    for (id in RETIRED) if (nm.getNotificationChannel(id) != null) runCatching { nm.deleteNotificationChannel(id) }
    if (nm.getNotificationChannel(WATCH) == null) {
      nm.createNotificationChannel(
        NotificationChannel(WATCH, "Background connection", NotificationManager.IMPORTANCE_MIN).apply {
          description = "Shown while Conduit stays connected in the background to alert you"
          setShowBadge(false)
        },
      )
    }
  }

  private fun alerting(nm: NotificationManager, id: String, name: String, what: String, pulses: LongArray) {
    if (Build.VERSION.SDK_INT < 26 || nm.getNotificationChannel(id) != null) return
    nm.createNotificationChannel(
      NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH).apply {
        description = what
        setSound(
          Settings.System.DEFAULT_NOTIFICATION_URI,
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build(),
        )
        enableVibration(true)
        vibrationPattern = pulses
      },
    )
  }

  /**
   * What the phone will really do with an alert, as the system holds it now (the person, or the
   * phone's maker, may have changed any of it). Read by logic/alertHealth.ts, which words it.
   */
  fun health(ctx: Context): Map<String, Any?> {
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    ensure(nm)
    val channels = listOf("needs", "failed", "finished").map { kind ->
      val c = if (Build.VERSION.SDK_INT >= 26) nm.getNotificationChannel(idOf(kind)) else null
      mapOf(
        "kind" to kind,
        "shown" to (c == null || c.importance > NotificationManager.IMPORTANCE_NONE),
        // below DEFAULT, Android neither sounds nor vibrates, whatever the channel says
        "sound" to (c == null || (c.importance >= NotificationManager.IMPORTANCE_DEFAULT && c.sound != null)),
        "vibrates" to (c == null || (c.importance >= NotificationManager.IMPORTANCE_DEFAULT && c.shouldVibrate())),
      )
    }
    return mapOf(
      "channels" to channels,
      "ringer" to ringer(ctx),
      "doNotDisturb" to (nm.currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL),
    )
  }

  private fun ringer(ctx: Context): String =
    when ((ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.ringerMode) {
      AudioManager.RINGER_MODE_SILENT -> "silent"
      AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
      else -> "normal"
    }
}
