package app.waychi.sms;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

/**
 * Waychi on the seller's phone: the phone that receives the bank's deposit SMS.
 * The seller enters the gateway address and key once; after that every deposit SMS
 * is sent to the gateway, which matches it to the customer's payment.
 */
public class MainActivity extends Activity {
    private static final int BLUE = 0xFF0500FF;
    private static final int REQ_SMS = 1;

    private Settings settings;
    private Forwarder forwarder;
    private EditText server, token, card, senders;
    private TextView status, log;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        settings = new Settings(this);
        forwarder = new Forwarder(this);
        setContentView(buildUi());
        askSmsPermission();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    private View buildUi() {
        ScrollView scroll = new ScrollView(this);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(20);
        col.setPadding(pad, pad, pad, pad);
        scroll.addView(col);

        TextView title = text("Waychi", 28, true);
        title.setTextColor(BLUE);
        col.addView(title);
        col.addView(text("درگاه کارت به کارت: این گوشی پیامک‌های واریز بانک را به درگاه می‌فرستد تا پرداخت مشتری خودکار تأیید شود. فقط پیامک‌های واریز فرستاده می‌شوند؛ رمزهای یکبار مصرف و پیام‌های شخصی از گوشی خارج نمی‌شوند.", 14, false));

        status = text("", 15, true);
        status.setPadding(0, dp(14), 0, dp(6));
        col.addView(status);

        server = field(col, "آدرس درگاه (https://…)", settings.server(), InputType.TYPE_TEXT_VARIATION_URI);
        token = field(col, "توکن درگاه", settings.token(), InputType.TYPE_TEXT_VARIATION_PASSWORD);
        card = field(col, "شناسه کارت در پی‌چی (اختیاری، مثلاً mellat1)", settings.cardId(), InputType.TYPE_TEXT_VARIATION_NORMAL);
        senders = field(col, "شماره فرستنده بانک (اختیاری، با کاما جدا کنید)", settings.senders(), InputType.TYPE_TEXT_VARIATION_NORMAL);

        col.addView(button("ذخیره", true, v -> {
            String url = server.getText().toString().trim();
            if (!Settings.isSecureUrl(url)) { toast("آدرس باید با https:// شروع شود."); return; }
            settings.save(url, token.getText().toString(), card.getText().toString(), senders.getText().toString());
            toast("ذخیره شد");
            refresh();
            background(() -> { if (!forwarder.flush()) forwarder.scheduleRetry(); });
        }));
        col.addView(button("بررسی اتصال", false, v -> background(() -> {
            String r = forwarder.check();
            runOnUiThread(() -> toast(r));
        })));
        col.addView(button("ارسال دوباره صف", false, v -> background(() -> {
            boolean empty = forwarder.flush();
            if (!empty) forwarder.scheduleRetry();
            runOnUiThread(this::refresh);
        })));

        Switch pause = new Switch(this);
        pause.setText("توقف موقت ارسال");
        pause.setChecked(settings.paused());
        pause.setPadding(0, dp(12), 0, dp(12));
        pause.setOnCheckedChangeListener((b, on) -> { settings.setPaused(on); refresh(); });
        col.addView(pause);

        col.addView(text("گزارش", 16, true));
        log = text("", 13, false);
        log.setTypeface(Typeface.MONOSPACE);
        col.addView(log);
        return scroll;
    }

    private void refresh() {
        boolean perm = hasSmsPermission();
        String line;
        if (!perm) line = "⚠️ اجازه دریافت پیامک داده نشده است.";
        else if (!settings.ready()) line = "⚠️ آدرس درگاه و توکن را وارد کنید.";
        else if (settings.paused()) line = "⏸ ارسال متوقف است.";
        else line = "✅ فعال";
        int pending = forwarder.pending();
        if (pending > 0) line += "  ·  در صف: " + pending;
        status.setText(line);
        log.setText(forwarder.log().isEmpty() ? "هنوز پیامکی نیامده." : forwarder.log());
    }

    private boolean hasSmsPermission() {
        return Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
    }

    private void askSmsPermission() {
        if (!hasSmsPermission() && Build.VERSION.SDK_INT >= 23) requestPermissions(new String[]{Manifest.permission.RECEIVE_SMS}, REQ_SMS);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        refresh();
    }

    // ---------- small UI helpers ----------

    private TextView text(String s, int sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(0xFF0B0B1A);
        t.setLineSpacing(0, 1.3f);
        t.setTextDirection(View.TEXT_DIRECTION_RTL);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private EditText field(LinearLayout col, String label, String value, int variation) {
        TextView l = text(label, 13, false);
        l.setPadding(0, dp(10), 0, dp(4));
        col.addView(l);
        EditText e = new EditText(this);
        e.setSingleLine(true); // before the input type, or a password would show in clear text
        e.setInputType(InputType.TYPE_CLASS_TEXT | variation);
        e.setText(value);
        e.setTextDirection(View.TEXT_DIRECTION_LTR);
        col.addView(e, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return e;
    }

    private Button button(String label, boolean primary, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(primary ? Color.WHITE : BLUE);
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(12));
        bg.setColor(primary ? BLUE : Color.WHITE);
        bg.setStroke(dp(2), BLUE);
        b.setBackground(bg);
        b.setGravity(Gravity.CENTER);
        b.setOnClickListener(onClick);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(48));
        lp.topMargin = dp(10);
        b.setLayoutParams(lp);
        return b;
    }

    private void background(Runnable r) { new Thread(r).start(); }

    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_LONG).show(); }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
