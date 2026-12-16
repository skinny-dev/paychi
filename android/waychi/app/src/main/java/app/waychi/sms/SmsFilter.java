package app.waychi.sms;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Decides which messages leave the phone. Only bank deposit messages are sent; one-time
 * passwords and everything personal stay here. The server parses the amount itself.
 */
final class SmsFilter {
    private static final Pattern SECRET = Pattern.compile(
        "رمز|کد\\s*(تایید|تأیید|ورود|یکبار)|پویا|password|passcode|otp|verification|\\bcode\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern DEPOSIT = Pattern.compile(
        "واریز|واريز|انتقال|نشست|^\\s*\\+\\s*[0-9۰-۹٠-٩][0-9۰-۹٠-٩,٬]{3,}|deposit|credited",
        Pattern.CASE_INSENSITIVE | Pattern.MULTILINE);

    private SmsFilter() {}

    static boolean shouldForward(String sender, String body, String allowedSenders) {
        if (body == null || body.trim().isEmpty()) return false;
        if (!allowedSenders.trim().isEmpty() && !senderAllowed(sender, allowedSenders)) return false;
        if (SECRET.matcher(body).find()) return false;
        return DEPOSIT.matcher(body).find();
    }

    static boolean senderAllowed(String sender, String allowedSenders) {
        String s = normalize(sender);
        for (String part : allowedSenders.split("[,،\\s]+")) {
            String a = normalize(part);
            if (!a.isEmpty() && (s.equals(a) || s.endsWith(a))) return true;
        }
        return false;
    }

    private static String normalize(String v) {
        return v == null ? "" : v.replaceAll("[\\s\\-+]", "").toLowerCase(Locale.ROOT);
    }
}
