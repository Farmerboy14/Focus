package com.caleb.focus;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.view.View;

/**
 * What sits between the phone's wallpaper and Focus's text. The wallpaper itself shows through (the window asks
 * Android for it), so this only shades it: a little at the top and bottom where the clock and apps are, more on
 * screens that are mostly reading, more again on a bright wallpaper. During Time with God, a faint warm glow.
 * It draws once; nothing animates.
 */
public class SkyView extends View {
    private final Paint scrim = new Paint(), veil = new Paint(), glow = new Paint();
    private float veilAlpha;
    private boolean god, photos;
    private final boolean bright;
    private int builtH = -1, builtW = -1;

    public SkyView(Context c, boolean isGod) {
        super(c);
        god = isGod;
        bright = Theme.bright(c);
        veil.setColor(0xFF000000);
    }

    /** Time with God: a faint warm glow from the top. */
    public void setDawn(boolean d) { if (god != d) { god = d; builtH = -1; invalidate(); } }

    /** The photo wall is behind: shade it less (the clock and apps sit on their own cards). */
    public void setPhotos(boolean p) { if (photos != p) { photos = p; builtH = -1; invalidate(); } }

    /** 0..1 extra shade over the whole wallpaper, for screens that are mostly text. */
    public void setVeil(float a) { veilAlpha = a; invalidate(); }

    @Override
    protected void onDraw(Canvas c) {
        int w = getWidth(), h = getHeight();
        if (w <= 0 || h <= 0) return;
        if (builtH != h || builtW != w) {
            builtH = h; builtW = w;
            int k = bright ? 0x22 : 0;
            // darker at the top (the clock) and the bottom (the apps), lighter through the middle
            int[] a = photos ? new int[]{0x70, 0x26, 0x0C, 0x2C, 0x88} : new int[]{0x8C + k, 0x40 + k, 0x26 + k, 0x66 + k, 0xC0 + k / 2};
            scrim.setShader(new LinearGradient(0, 0, 0, h,
                    new int[]{a[0] << 24, a[1] << 24, a[2] << 24, a[3] << 24, a[4] << 24},
                    new float[]{0f, 0.28f, 0.5f, 0.74f, 1f}, Shader.TileMode.CLAMP));
            glow.setShader(new RadialGradient(w * 0.5f, 0, Math.max(w, h) * 0.75f, 0x30F2D38A, 0x00F2D38A, Shader.TileMode.CLAMP));
        }
        c.drawRect(0, 0, w, h, scrim);
        float v = veilAlpha * 0.85f + (bright && veilAlpha > 0 ? 0.1f : 0f);
        if (v > 0) { veil.setAlpha((int) (255 * Math.min(0.9f, v))); c.drawRect(0, 0, w, h, veil); }
        if (god) c.drawRect(0, 0, w, h, glow);
    }
}
