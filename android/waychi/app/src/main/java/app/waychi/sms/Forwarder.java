package app.waychi.sms;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Keeps deposit messages in a small queue on the phone and sends them to the gateway
 * (POST /api/gateway/deposits). A message stays queued until the server has it, so a
 * phone without internet catches up later. The server ignores duplicates.
 */
final class Forwarder {
    private static final long MAX_AGE_MS = 3L * 24 * 60 * 60 * 1000; // the server refuses older times anyway
    private static final int MAX_QUEUE = 500;
    private static final int MAX_LOG = 30;
    private static final Object LOCK = new Object();

    private final Context context;
    private final SharedPreferences prefs;
    private final Settings settings;

    Forwarder(Context context) {
        this.context = context.getApplicationContext();
        this.prefs = this.context.getSharedPreferences("waychi_queue", Context.MODE_PRIVATE);
        this.settings = new Settings(this.context);
    }

    void enqueue(String sender, String body, long receivedAt) {
        synchronized (LOCK) {
            try {
                JSONArray queue = queue();
                if (queue.length() >= MAX_QUEUE) queue.remove(0);
                queue.put(new JSONObject().put("sender", sender).put("text", body).put("at", receivedAt));
                prefs.edit().putString("queue", queue.toString()).apply();
                log("📩 " + preview(body));
            } catch (Exception e) {
                log("⚠️ " + e.getMessage());
            }
        }
    }

    int pending() {
        synchronized (LOCK) { return queue().length(); }
    }

    /** Sends everything queued. Returns true when the queue is empty afterwards. */
    boolean flush() {
        synchronized (LOCK) {
            if (settings.paused() || !settings.ready()) return queue().length() == 0;
            JSONArray queue = queue();
            JSONArray keep = new JSONArray();
            boolean stop = false;
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item == null) continue;
                if (System.currentTimeMillis() - item.optLong("at") > MAX_AGE_MS) { log("🗑 too old: " + preview(item.optString("text"))); continue; }
                if (stop) { keep.put(item); continue; }
                int status = send(item);
                if (status >= 200 && status < 300) {
                    log((status == 201 ? "✅ " : "↺ ") + preview(item.optString("text")));
                } else if (status == 400 || status == 413) {
                    log("🗑 refused (" + status + "): " + preview(item.optString("text")));
                } else {
                    // Network down, server busy, or the key/address is wrong: keep it and try later.
                    log(status == 401 ? "🔑 wrong token" : status == 403 ? "🔒 server needs https" : "⏳ will retry (" + status + ")");
                    keep.put(item);
                    stop = true;
                }
            }
            prefs.edit().putString("queue", keep.toString()).apply();
            return keep.length() == 0;
        }
    }

    /** Asks the server for /api/health. Returns a short line for the screen. */
    String check() {
        if (!settings.ready()) return "آدرس سرور (https) و توکن را وارد کنید.";
        HttpURLConnection c = null;
        try {
            c = open(settings.server() + "/api/health", "GET");
            int status = c.getResponseCode();
            return status == 200 ? "اتصال برقرار است ✅" : "سرور پاسخ داد: " + status;
        } catch (Exception e) {
            return "اتصال برقرار نشد: " + e.getMessage();
        } finally {
            if (c != null) c.disconnect();
        }
    }

    void scheduleRetry() {
        JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null) return;
        JobInfo job = new JobInfo.Builder(RetryJob.ID, new ComponentName(context, RetryJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
            .build();
        js.schedule(job);
    }

    String log() { return prefs.getString("log", ""); }

    private int send(JSONObject item) {
        HttpURLConnection c = null;
        try {
            c = open(settings.server() + "/api/gateway/deposits", "POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            c.setRequestProperty("Authorization", "Bearer " + settings.token());
            JSONObject body = new JSONObject()
                .put("text", item.optString("text"))
                .put("receivedAt", item.optLong("at"));
            if (!settings.cardId().isEmpty()) body.put("card", settings.cardId());
            try (OutputStream out = c.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
            int status = c.getResponseCode();
            try (InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream()) { if (in != null) while (in.read() != -1) { /* drain */ } }
            return status;
        } catch (Exception e) {
            return -1;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private HttpURLConnection open(String url, String method) throws Exception {
        if (!Settings.isSecureUrl(url)) throw new IllegalStateException("https only");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15_000);
        c.setReadTimeout(20_000);
        c.setRequestProperty("User-Agent", "Waychi-Android/" + BuildConfigInfo.VERSION);
        return c;
    }

    private JSONArray queue() {
        try { return new JSONArray(prefs.getString("queue", "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    private void log(String line) {
        String time = new SimpleDateFormat("MM/dd HH:mm", Locale.ROOT).format(new Date());
        String[] old = prefs.getString("log", "").split("\n");
        StringBuilder sb = new StringBuilder(time).append("  ").append(line);
        for (int i = 0; i < old.length && i < MAX_LOG - 1; i++) if (!old[i].isEmpty()) sb.append('\n').append(old[i]);
        prefs.edit().putString("log", sb.toString()).apply();
    }

    /** First line only, so the screen never shows a whole message. */
    private static String preview(String text) {
        String first = text == null ? "" : text.trim().split("\n")[0];
        return first.length() > 40 ? first.substring(0, 40) + "…" : first;
    }
}
