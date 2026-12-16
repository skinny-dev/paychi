package app.waychi.sms;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;

import java.util.LinkedHashMap;
import java.util.Map;

/** Gets every incoming SMS, keeps bank deposits only, and hands them to the Forwarder. */
public class SmsReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
        SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (parts == null || parts.length == 0) return;
        // A long SMS arrives in parts: join them per sender.
        Map<String, StringBuilder> bodies = new LinkedHashMap<>();
        long at = System.currentTimeMillis();
        for (SmsMessage p : parts) {
            if (p == null) continue;
            String from = p.getDisplayOriginatingAddress();
            bodies.computeIfAbsent(from == null ? "" : from, k -> new StringBuilder()).append(p.getDisplayMessageBody());
            if (p.getTimestampMillis() > 0) at = p.getTimestampMillis();
        }
        Settings settings = new Settings(context);
        Forwarder forwarder = new Forwarder(context);
        boolean any = false;
        for (Map.Entry<String, StringBuilder> e : bodies.entrySet()) {
            String body = e.getValue().toString();
            if (SmsFilter.shouldForward(e.getKey(), body, settings.senders())) {
                forwarder.enqueue(e.getKey(), body, at);
                any = true;
            }
        }
        if (!any) return;
        final PendingResult result = goAsync();
        new Thread(() -> {
            try {
                if (!forwarder.flush()) forwarder.scheduleRetry();
            } finally {
                result.finish();
            }
        }).start();
    }
}
