package com.caleb.focus;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The home screen's player: what YouTube Music is playing on the phone or the PC beside it, with its controls.
 * Hidden when nothing is. Tap the song to open YouTube Music (subject to the block, like any app).
 */
public class MusicCard extends LinearLayout {
    private final Activity a;
    private final ImageView art;
    private final TextView where, song, who;
    private final Btn play;
    private final Bar bar;
    private String prefer = "phone";
    private Music.Now shown;
    private boolean leaving;
    // Between songs YouTube Music briefly has no song: wait a moment before hiding, so the card doesn't blink.
    private final Runnable hideIfGone = new Runnable() {
        @Override public void run() { leaving = false; if (Music.get(a).best(prefer) == null) { shown = null; setVisibility(GONE); } else show(); }
    };
    private final Runnable dropArt = new Runnable() {
        @Override public void run() { if (shown == null || shown.art == null) art.setImageDrawable(null); }
    };
    private final Runnable update = new Runnable() { @Override public void run() { show(); } };
    private final Runnable tick = new Runnable() {
        @Override public void run() { if (shown != null) bar.set(shown); postDelayed(this, 1000); }
    };

    public MusicCard(Activity act) {
        super(act);
        a = act;
        setOrientation(VERTICAL);
        setBackground(new Ui.StoneDrawable(act, Ui.STONE, Ui.ice(0x1A), 18));
        setPadding(Ui.dp(act, 10), Ui.dp(act, 10), Ui.dp(act, 12), Ui.dp(act, 8));

        LinearLayout row = Ui.row(act);
        row.setGravity(Gravity.CENTER_VERTICAL);
        art = new ImageView(act);
        art.setScaleType(ImageView.ScaleType.CENTER_CROP);
        art.setClipToOutline(true);
        art.setOutlineProvider(new android.view.ViewOutlineProvider() {
            @Override public void getOutline(View v, android.graphics.Outline o) { o.setRoundRect(0, 0, v.getWidth(), v.getHeight(), Ui.dpf(a, 10)); }
        });
        art.setBackgroundColor(Ui.ice(0x22));
        row.addView(art, new LinearLayout.LayoutParams(Ui.dp(act, 46), Ui.dp(act, 46)));

        LinearLayout text = Ui.column(act);
        text.setPadding(Ui.dp(act, 12), 0, Ui.dp(act, 6), 0);
        where = Ui.mono(act, "", 10, Ui.MUTED);
        song = Ui.text(act, "", 14, Ui.INK, Ui.SORA_MED);
        song.setSingleLine(true);
        song.setEllipsize(TextUtils.TruncateAt.END);
        who = Ui.text(act, "", 12, Ui.MUTED, Ui.SORA);
        who.setSingleLine(true);
        who.setEllipsize(TextUtils.TruncateAt.END);
        text.addView(where);
        text.addView(song, Ui.lp(Ui.MATCH, Ui.WRAP, Ui.dp(act, 2)));
        text.addView(who, Ui.lp(Ui.MATCH, Ui.WRAP));
        text.setClickable(true);
        text.setOnClickListener(new OnClickListener() {
            @Override public void onClick(View v) {
                if (shown != null && "pc".equals(shown.device) && Music.get(a).phone() != null) { prefer = "phone"; show(); }
                else HomeActivity.openApp(a, Music.YTM);
            }
        });
        row.addView(text, new LinearLayout.LayoutParams(0, Ui.WRAP, 1f));

        row.addView(button("prev"));
        play = button("toggle");
        row.addView(play);
        row.addView(button("next"));
        addView(row);

        bar = new Bar(act);
        addView(bar, Ui.lp(Ui.MATCH, Ui.dp(act, 3), Ui.dp(act, 9)));
        setVisibility(GONE);
    }

    private Btn button(final String cmd) {
        Btn t = new Btn(a, cmd);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(Ui.dp(a, 40), Ui.dp(a, 40));
        p.leftMargin = Ui.dp(a, 6);
        t.setLayoutParams(p);
        t.setOnClickListener(new OnClickListener() {
            @Override public void onClick(View v) {
                if (shown == null) return;
                Ui.vibrate(a);
                Music.get(a).control(shown.device, cmd);
                if ("toggle".equals(cmd)) { shown.playing = !shown.playing; paintPlay(); }
            }
        });
        return t;
    }

    private void paintPlay() { if (shown != null) play.setPlaying(shown.playing); }

    /** A round button with a drawn play / pause / previous / next sign (emoji glyphs would come out in colour). */
    private static final class Btn extends View {
        private final String kind;
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final android.graphics.Path path = new android.graphics.Path();
        private boolean playing;
        Btn(Activity c, String kind) {
            super(c);
            this.kind = kind;
            setBackground(new Ui.StoneDrawable(c, Ui.STONE, Ui.ice(0x20), 999));
            setClickable(true);
            setFocusable(true);
            setContentDescription("toggle".equals(kind) ? "Play or pause" : "prev".equals(kind) ? "Previous song" : "Next song");
            Ui.press(this);
            p.setColor("toggle".equals(kind) ? Ui.GOLD : Ui.INK);
        }
        void setPlaying(boolean on) { if (on != playing) { playing = on; invalidate(); } }
        @Override protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f, s = Math.min(getWidth(), getHeight()) * 0.17f;
            path.reset();
            if ("toggle".equals(kind) && playing) {
                c.drawRoundRect(new RectF(cx - s * 0.95f, cy - s, cx - s * 0.3f, cy + s), s * 0.15f, s * 0.15f, p);
                c.drawRoundRect(new RectF(cx + s * 0.3f, cy - s, cx + s * 0.95f, cy + s), s * 0.15f, s * 0.15f, p);
                return;
            }
            if ("toggle".equals(kind)) {
                path.moveTo(cx - s * 0.7f, cy - s); path.lineTo(cx + s * 1.05f, cy); path.lineTo(cx - s * 0.7f, cy + s); path.close();
                c.drawPath(path, p);
                return;
            }
            float d = "next".equals(kind) ? 1 : -1;        // which way the triangle points
            float tip = cx + d * s * 0.55f, back = cx - d * s * 0.9f;
            path.moveTo(back, cy - s * 0.85f); path.lineTo(tip, cy); path.lineTo(back, cy + s * 0.85f); path.close();
            c.drawPath(path, p);
            float bar = tip + d * s * 0.12f;
            c.drawRect(Math.min(bar, bar + d * s * 0.3f), cy - s * 0.85f, Math.max(bar, bar + d * s * 0.3f), cy + s * 0.85f, p);
        }
    }

    public void start() {
        Music.get(a).watch(update);
        Music.get(a).refresh();
        show();
        removeCallbacks(tick);
        post(tick);
    }

    public void stop() {
        Music.get(a).unwatch(update);
        removeCallbacks(tick);
        removeCallbacks(hideIfGone);
        removeCallbacks(dropArt);
    }

    private void show() {
        Music m = Music.get(a);
        Music.Now n = m.best(prefer);
        if (n == null) {
            if (getVisibility() == VISIBLE && !leaving) { leaving = true; postDelayed(hideIfGone, 4000); }
            else if (getVisibility() != VISIBLE) shown = null;
            return;
        }
        removeCallbacks(hideIfGone);
        leaving = false;
        shown = n;
        boolean both = m.phone() != null && m.pc() != null;
        where.setText(("pc".equals(n.device) ? "On your PC" : "On your phone") + (both ? "  ·  tap for the " + ("pc".equals(n.device) ? "phone" : "PC") : ""));
        if (both) where.setOnClickListener(new OnClickListener() {
            @Override public void onClick(View v) { prefer = "pc".equals(shown.device) ? "phone" : "pc"; show(); }
        });
        song.setText(n.title);
        who.setText(n.artist + (n.album.length() > 0 && !n.album.equals(n.title) ? " · " + n.album : ""));
        Bitmap b = n.art;
        // a new song's cover can come a moment after its title: keep the last one briefly
        removeCallbacks(dropArt);
        if (b != null) art.setImageBitmap(b); else postDelayed(dropArt, 4000);
        paintPlay();
        bar.set(n);
        if (getVisibility() != VISIBLE) { setVisibility(VISIBLE); Ui.stagger(this); }
    }

    /** How far through the song. */
    private static final class Bar extends View {
        private final Paint track = new Paint(Paint.ANTI_ALIAS_FLAG), fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF r = new RectF();
        private float f;
        Bar(Activity c) { super(c); track.setColor(Ui.ice(0x22)); fill.setColor(Ui.ICE); }
        void set(Music.Now n) {
            float v = n.durationMs > 0 ? n.position() / (float) n.durationMs : 0f;
            if (Math.abs(v - f) > 0.001f) { f = v; invalidate(); }
        }
        @Override protected void onDraw(Canvas c) {
            float h = getHeight(), w = getWidth();
            r.set(0, 0, w, h);
            c.drawRoundRect(r, h / 2, h / 2, track);
            r.set(0, 0, Math.max(h, w * f), h);
            c.drawRoundRect(r, h / 2, h / 2, fill);
        }
    }
}
