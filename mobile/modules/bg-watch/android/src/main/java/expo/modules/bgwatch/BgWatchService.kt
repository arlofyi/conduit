package expo.modules.bgwatch

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import org.json.JSONObject

/**
 * Foreground service that runs only while the app is in the background with a Notify switch
 * on: one [Link] to the computer, [WatchRules] deciding what to show, and the notifications.
 * Its own ongoing notification sits on a minimum-importance channel (no sound, no status-bar
 * icon) so it stays out of the way.
 *
 * Not sticky: the token is in memory only, so a service the system restarted on its own would
 * have nothing to connect with. Every notification it posted goes when it stops -- back in the
 * app, the in-app cards say the same thing.
 */
class BgWatchService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private var link: Link? = null
  private var applied: WatchConfig? = null
  private var rules: WatchRules? = null
  private val posted = HashMap<String, String>()
  /** what the group summary last said (null: not posted) */
  private var summarySig: String? = null
  /** what the permanent notification last said */
  private var ongoingSays: Pair<String, String>? = null
  private var netCallback: ConnectivityManager.NetworkCallback? = null
  /** the time-driven re-check (a finish settling, a lost link becoming news): WatchRules.nextWakeAt */
  private val wake = Runnable {
    rules?.onTick(now())
    render()
  }
  /** the link's phase changes reach the rules (unreachable alert) */
  private val phaseListener: () -> Unit = {
    main.post {
      rules?.let { r ->
        r.onLink(BgWatchState.phase, now())
        render()
      }
    }
  }
  private var listening = false
  /** when the backstop alarm is set for (elapsedRealtime ms); null: none set */
  private var alarmAt: Long? = null
  /** the last VPN state the rules were told (networkChanged skips a repeat) */
  private var lastTunnel: Boolean? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    NativeLog.init(this)
    // A previous process may have left notifications nobody can cancel any more.
    cancelAllOurs(this)
    (getSystemService(NOTIFICATION_SERVICE) as? NotificationManager)?.let { AlertChannels.ensure(it) }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val cfg = BgWatchState.config
    // startForeground first, always: a service started with startForegroundService that stops
    // without calling it crashes the app.
    try {
      goForeground(cfg)
    } catch (e: Exception) {
      // e.g. ForegroundServiceStartNotAllowedException: logged, then the same failure as before
      NativeLog.error("bgwatch", "foreground.refused", e)
      throw e
    }
    val stopAsked = intent?.action == ACTION_STOP
    if (stopAsked || cfg == null) {
      // The ongoing notification's Stop: JS reads reason "stopped" (as PortMirror reports it).
      if (stopAsked) BgWatchState.reason = REASON_STOPPED
      BgWatchState.config = null
      stopSelf()
      return START_NOT_STICKY
    }
    if (intent?.action == ACTION_WAKE) {
      // The backstop alarm: the Handler's clock stood still while the CPU slept, so do now
      // what its wake (and the link's redial) would have done.
      alarmAt = null // it has fired: the next render sets a fresh one if one is still due
      rules?.let { r ->
        r.onTick(now())
        render()
        link?.nudge()
        return START_NOT_STICKY
      }
    }
    BgWatchState.service = this
    BgWatchState.running = true
    BgWatchState.reason = null
    apply(cfg)
    watchNetwork()
    if (!listening) {
      BgWatchState.addListener(phaseListener)
      listening = true
    }
    return START_NOT_STICKY
  }

  /** Bring the service in line with [cfg]: a new endpoint or token starts a new link and new
   * rules; a prefs change only re-decides what is showing. Main thread. */
  fun apply(cfg: WatchConfig) {
    main.post {
      if (!cfg.sameEndpoint(applied)) {
        link?.close()
        val (seen, signals) = WatchRules.baselineOf(cfg.baseline, now())
        val tunnel = tunnelUp()
        lastTunnel = tunnel
        rules = WatchRules(seen, signals).also { it.onNetwork(tunnel) }
        BgWatchState.updatePhase("connecting")
        link = Link(main, cfg, ::onFrame, ::fatal).also { it.start() }
        // the phase may already have been "connecting" (no change event): the clock starts now
        rules?.onLink(BgWatchState.phase, now())
      }
      applied = cfg
      render()
    }
  }

  private fun onFrame(o: JSONObject) {
    val r = rules ?: return
    when (o.optString("type")) {
      "projects" -> r.onProjects(WatchRules.sessionsOf(o), now())
      "pending" -> r.onSnapshot(WatchRules.itemsOf(o.optJSONArray("asks")) + WatchRules.itemsOf(o.optJSONArray("permissions")))
      "pendingAdded" -> o.optJSONObject("item")?.let { WatchRules.itemOf(it) }?.let { r.onAdded(it) }
      "resolved" -> o.optString("id").takeIf { it.isNotEmpty() }?.let { r.onResolved(it) }
      // a Linux computer's "sudo for sessions": its own frames, its own snapshot family
      "sudoPending" -> r.onSnapshot(WatchRules.sudoItemsOf(o.optJSONArray("items")), sudo = true)
      "sudoAdded" -> o.optJSONObject("item")?.let { WatchRules.sudoItemOf(it) }?.let { r.onAdded(it) }
      "sudoResolved" -> o.optString("id").takeIf { it.isNotEmpty() }?.let { r.onResolved(it) }
      "rootChats" -> r.onChats(WatchRules.chatTitlesOf(o))
      "rootChatEvent" -> {
        val chatId = o.optString("chatId").takeIf { it.isNotEmpty() } ?: return
        val result = if (o.isNull("result")) null else o.optString("result")
        r.onChatEvent(o.optString("event"), chatId, result, o.optBoolean("isError", false))
      }
      else -> return
    }
    render()
  }

  /** Wall-clock ms for the rules. Elapsed-realtime based, so a clock change cannot fire or stall a settle. */
  private fun now(): Long = SystemClock.elapsedRealtime()

  /** Tailscale on Android is a VPN: with none up, an unreachable computer is expected, not news. */
  private fun tunnelUp(): Boolean {
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
    return runCatching {
      @Suppress("DEPRECATION")
      cm.allNetworks.any { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true }
    }.getOrDefault(true)
  }

  /** Re-check when the rules next need time to pass; one pending wake at a time.
   * The Handler's delay counts uptime, which stands still while the CPU sleeps (screen off), so
   * an inexact alarm backs it up: it lands at most a few minutes late (Doze batches it), wakes
   * the CPU, and arrives as ACTION_WAKE. No wakelock and no exact-alarm permission. */
  private fun scheduleWake(r: WatchRules) {
    main.removeCallbacks(wake)
    val at = r.nextWakeAt()
    if (at == null) {
      cancelAlarm()
      return
    }
    main.postDelayed(wake, (at - now()).coerceAtLeast(0) + WAKE_SLACK_MS)
    setAlarm(at + ALARM_SLACK_MS)
  }

  private fun wakeIntent(): PendingIntent = PendingIntent.getService(
    this,
    2,
    Intent(this, BgWatchService::class.java).setAction(ACTION_WAKE),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )

  /** Replace the backstop alarm (the same PendingIntent, so one at a time); unchanged: left alone. */
  private fun setAlarm(at: Long) {
    if (alarmAt == at) return
    val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    runCatching { am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, wakeIntent()) }
      .onSuccess { alarmAt = at }
      .onFailure { NativeLog.warn("bgwatch", "alarm.failed", it) }
  }

  private fun cancelAlarm() {
    if (alarmAt == null) return
    alarmAt = null
    val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    runCatching { am.cancel(wakeIntent()) }
  }

  /** watch.ts diffNotifications: post what is new or changed, cancel what is no longer wanted.
   * An unchanged notification is never re-posted (signature), and a changed one updates in
   * place with setOnlyAlertOnce, so only a NEW notification makes a sound. */
  private fun render() {
    val cfg = applied ?: return
    val r = rules ?: return
    scheduleWake(r)
    val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    val desired = r.desired(cfg.prefs)
    val group = groupKey(cfg)
    val keep = HashSet<String>()
    ongoing(cfg)
    // The summary goes up BEFORE a child posted with it, so the children never sit ungrouped.
    renderSummary(nm, cfg, group, desired)
    for (n in desired) {
      keep.add(n.key)
      if (posted[n.key] == n.signature) continue
      posted[n.key] = n.signature
      runCatching { nm.notify(TAG_PREFIX + n.key, ITEM_ID, build(n, group)) }
        .onFailure { NativeLog.warn("bgwatch", "notify.failed", it, n.channel) }
    }
    for (k in posted.keys.filter { it !in keep }) {
      posted.remove(k)
      runCatching { nm.cancel(TAG_PREFIX + k, ITEM_ID) }
    }
  }

  /** One group per computer, so a fleet stacks into one entry in the shade instead of flooding it. */
  private fun groupKey(cfg: WatchConfig): String =
    GROUP_PREFIX + (cfg.computer.takeIf { it.isNotBlank() } ?: cfg.addresses.firstOrNull() ?: "")

  /** The group's summary: up while any agent notification is, re-posted only when its text changes.
   * It never alerts by itself (GROUP_ALERT_CHILDREN): the child that arrived does. */
  private fun renderSummary(nm: NotificationManager, cfg: WatchConfig, group: String, desired: List<WatchNotification>) {
    if (desired.isEmpty()) {
      if (summarySig != null) {
        summarySig = null
        runCatching { nm.cancel(SUMMARY_TAG, ITEM_ID) }
      }
      return
    }
    val needs = desired.count { it.channel == "needs" }
    val failed = desired.count { it.channel == "failed" }
    val done = desired.count { it.channel == "finished" }
    val other = desired.size - needs - failed - done
    val text = listOfNotNull(
      if (needs > 0) (if (needs == 1) "1 needs you" else "$needs need you") else null,
      if (failed > 0) "$failed failed" else null,
      if (done > 0) "$done finished" else null,
      if (other > 0) (if (other == 1) "1 update" else "$other updates") else null,
    ).joinToString(" · ")
    val from = cfg.computer.takeIf { it.isNotBlank() } ?: "your computer"
    val kind = if (needs > 0) "needs" else if (failed > 0) "failed" else if (done > 0) "finished" else "status"
    val channel = AlertChannels.idOf(kind)
    val sig = listOf(group, channel, from, text).toString()
    if (sig == summarySig) return
    summarySig = sig
    val public = NotificationCompat.Builder(this, channel)
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle(WatchRules.APP_TITLE)
      .setContentText(WatchRules.publicText(kind))
      .build()
    val summary = NotificationCompat.Builder(this, channel)
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle(WatchRules.APP_TITLE)
      .setContentText(text)
      .setSubText(from)
      .setGroup(group)
      .setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setContentIntent(openIntent(null, "summary"))
      .build()
    runCatching { nm.notify(SUMMARY_TAG, ITEM_ID, summary) }
  }

  private fun build(n: WatchNotification, group: String): Notification {
    val needs = n.channel == "needs"
    val channel = AlertChannels.idOf(n.channel)
    val open = openIntent(n.target, n.key)
    val public = NotificationCompat.Builder(this, channel)
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle(WatchRules.APP_TITLE)
      .setContentText(WatchRules.publicText(n.channel))
      .build()
    return NotificationCompat.Builder(this, channel)
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle(n.title)
      .setContentText(n.body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(n.body))
      .setSubText(n.subtitle)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(if (needs) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_STATUS)
      // a command or question is not for the lock screen unless the reader allows that
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setGroup(group)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      // already seen in the app: it stays in the list until answered, without a second sound
      .setSilent(n.quiet)
      .setContentIntent(open)
      .build()
  }

  /** The app's launch intent; with a target, the chat it should open (read back by the module). */
  private fun openIntent(target: Target?, key: String): PendingIntent? {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (target != null) {
      launch.putExtra(EXTRA_NONCE, BgWatchState.openNonce)
      launch.putExtra(EXTRA_SESSION, target.sessionId)
      launch.putExtra(EXTRA_PROJECT, target.projectId)
      launch.putExtra(EXTRA_NAME, target.name)
      launch.putExtra(EXTRA_BRANCH, target.branch ?: "")
    }
    // one request code per notification, so each keeps its own extras
    return PendingIntent.getActivity(this, key.hashCode(), launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun fatal(reason: String) {
    NativeLog.warn("bgwatch", "link.fatal", detail = reason)
    BgWatchState.reason = reason
    BgWatchState.config = null
    stopSelf()
  }

  private fun watchNetwork() {
    if (netCallback != null) return
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val cb = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        main.post {
          link?.networkBack()
          networkChanged()
        }
      }

      override fun onLost(network: Network) {
        main.post { networkChanged() }
      }

      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        main.post { networkChanged() }
      }
    }
    if (runCatching { cm.registerDefaultNetworkCallback(cb) }.isSuccess) netCallback = cb
  }

  /** A VPN coming or going decides whether "can't reach your computer" is news. The callback
   * fires on every capability change (signal strength too), so an unchanged VPN state is skipped. */
  private fun networkChanged() {
    val r = rules ?: return
    val tunnel = tunnelUp()
    if (tunnel == lastTunnel) return
    lastTunnel = tunnel
    r.onNetwork(tunnel)
    render()
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    cancelAlarm()
    lastTunnel = null
    if (listening) {
      BgWatchState.removeListener(phaseListener)
      listening = false
    }
    link?.close()
    link = null
    rules = null
    applied = null
    posted.clear()
    summarySig = null
    netCallback?.let { cb ->
      runCatching { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(cb) }
    }
    netCallback = null
    cancelAllOurs(this)
    if (BgWatchState.service === this) BgWatchState.service = null
    BgWatchState.running = false
    BgWatchState.updatePhase("stopped")
    BgWatchState.changed()
    super.onDestroy()
  }

  private fun goForeground(cfg: WatchConfig?) {
    ongoingSays = ongoingText(cfg)
    val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
    ServiceCompat.startForeground(this, ONGOING_ID, ongoingNotification(cfg), type)
  }

  /** The permanent notification follows what the agents are doing; re-posted only when its words change. */
  private fun ongoing(cfg: WatchConfig) {
    val says = ongoingText(cfg)
    if (says == ongoingSays) return
    ongoingSays = says
    val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    runCatching { nm.notify(ONGOING_ID, ongoingNotification(cfg)) }
  }

  /** Its title and text: the computer, and what is going on there (WatchRules.statusLine). */
  private fun ongoingText(cfg: WatchConfig?): Pair<String, String> {
    val computer = cfg?.computer?.takeIf { it.isNotBlank() }
    return (if (computer == null) "Connected to your computer" else "Connected to $computer") to
      (rules?.statusLine() ?: "Connecting to your computer")
  }

  private fun ongoingNotification(cfg: WatchConfig?): Notification {
    val (title, text) = ongoingText(cfg)
    val stop = PendingIntent.getService(
      this,
      1,
      Intent(this, BgWatchService::class.java).setAction(ACTION_STOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    return NotificationCompat.Builder(this, AlertChannels.WATCH)
      .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
      .setContentTitle(title)
      .setContentText(text)
      .setOngoing(true)
      .setSilent(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setContentIntent(openIntent(null, "ongoing"))
      .addAction(0, "Stop alerts", stop)
      .build()
  }

  companion object {
    const val EXTRA_SESSION = "expo.modules.bgwatch.SESSION"
    const val EXTRA_PROJECT = "expo.modules.bgwatch.PROJECT"
    const val EXTRA_NAME = "expo.modules.bgwatch.NAME"
    const val EXTRA_BRANCH = "expo.modules.bgwatch.BRANCH"
    const val EXTRA_NONCE = "expo.modules.bgwatch.NONCE"
    const val ACTION_STOP = "expo.modules.bgwatch.STOP"
    /** the backstop alarm (scheduleWake) */
    const val ACTION_WAKE = "expo.modules.bgwatch.WAKE"
    /** BgWatchState.reason after the ongoing notification's Stop */
    const val REASON_STOPPED = "stopped"
    /** a wake lands just after its deadline, never just before */
    private const val WAKE_SLACK_MS = 50L
    /** the alarm is only a backstop: it lands after the Handler's wake would have, when awake */
    private const val ALARM_SLACK_MS = 1_000L
    private const val TAG_PREFIX = "bgwatch:"
    // under TAG_PREFIX, so cancelAllOurs takes the summary down too
    private const val SUMMARY_TAG = TAG_PREFIX + "summary"
    private const val GROUP_PREFIX = "expo.modules.bgwatch.group:"
    private const val ITEM_ID = 1
    private const val ONGOING_ID = 0x4257

    private const val TEST_TAG = "bgtest"
    // not under TAG_PREFIX: starting or stopping the watcher must leave it alone
    private const val WAITING_TAG = "bgwaiting"
    // its own request code: the same launch intent under a session's would replace that one's target
    private const val WAITING_REQUEST = 0x5754

    /** "2 messages waiting to send", with no sound: he has just put the phone away. */
    fun postWaiting(ctx: Context, text: String): Boolean {
      val nm = ctx.getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      AlertChannels.ensure(nm)
      val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
        PendingIntent.getActivity(ctx, WAITING_REQUEST, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      }
      val n = NotificationCompat.Builder(ctx, AlertChannels.STATUS)
        .setSmallIcon(android.R.drawable.stat_notify_chat)
        .setContentTitle(text)
        .setContentText("They go when you open Conduit with a connection.")
        .setSilent(true)
        .setAutoCancel(true)
        .setContentIntent(open)
        .build()
      return runCatching { nm.notify(WAITING_TAG, ITEM_ID, n) }
        .onFailure { NativeLog.warn("bgwatch", "waiting.failed", it) }
        .isSuccess
    }

    fun cancelWaiting(ctx: Context) {
      val nm = ctx.getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      runCatching { nm.cancel(WAITING_TAG, ITEM_ID) }
    }

    /** The Settings test: a real alert on the "needs you" channel. Replaced, so it sounds each time. */
    fun postTest(ctx: Context): Boolean {
      val nm = ctx.getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      AlertChannels.ensure(nm)
      nm.cancel(TEST_TAG, ITEM_ID)
      val n = NotificationCompat.Builder(ctx, AlertChannels.NEEDS)
        .setSmallIcon(android.R.drawable.stat_notify_chat)
        .setContentTitle(WatchRules.APP_TITLE)
        .setContentText("Test alert. This is how an agent asking for you sounds and feels.")
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_REMINDER)
        .setAutoCancel(true)
        .setTimeoutAfter(60_000)
        .build()
      return runCatching { nm.notify(TEST_TAG, ITEM_ID, n) }
        .onFailure { NativeLog.warn("bgwatch", "test.failed", it) }
        .isSuccess
    }

    /** Take down every notification this watcher posted (any process). */
    fun cancelAllOurs(ctx: Context) {
      val nm = ctx.getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      runCatching {
        for (sbn in nm.activeNotifications) {
          if (sbn.tag?.startsWith(TAG_PREFIX) == true) nm.cancel(sbn.tag, sbn.id)
        }
      }
    }
  }
}
