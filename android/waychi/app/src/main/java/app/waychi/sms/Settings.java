package app.waychi.sms;

import android.content.Context;
import android.content.SharedPreferences;

/** What the seller types once: where to send deposits and with which key. Stored on this phone only. */
final class Settings {
    private final SharedPreferences prefs;

    Settings(Context context) {
        prefs = context.getSharedPreferences("waychi", Context.MODE_PRIVATE);
    }

    String server() { return prefs.getString("server", ""); }
    String token() { return prefs.getString("token", ""); }
    /** The card id in the Paychi config (mellat1): helps when the SMS doesn't name the account. */
    String cardId() { return prefs.getString("card", ""); }
    /** Bank sender numbers, comma separated. Empty: any sender, deposit-looking messages only. */
    String senders() { return prefs.getString("senders", ""); }
    boolean paused() { return prefs.getBoolean("paused", false); }

    void save(String server, String token, String cardId, String senders) {
        prefs.edit()
            .putString("server", server.trim().replaceAll("/+$", ""))
            .putString("token", token.trim())
            .putString("card", cardId.trim())
            .putString("senders", senders.trim())
            .apply();
    }

    void setPaused(boolean paused) { prefs.edit().putBoolean("paused", paused).apply(); }

    boolean ready() { return isSecureUrl(server()) && !token().isEmpty(); }

    /** The token must never cross the network in clear text. */
    static boolean isSecureUrl(String url) {
        return url.startsWith("https://") && url.length() > "https://".length();
    }
}
