package com.caleb.focus;

import android.app.WallpaperColors;
import android.app.WallpaperManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.os.Build;

import java.io.File;

/**
 * The look follows your wallpaper. Focus shows the phone's own wallpaper behind every screen (change it in
 * Android's Wallpaper & style and Focus fits it), and takes its accent colour from it: Material You's accent on
 * Android 12 and up, or the wallpaper's main colour before that. Gold stays for Time with God.
 */
public final class Theme {
    private Theme() { }

    public static final int DEFAULT_ACCENT = 0xFFA8C7FA;

    static SharedPreferences prefs(Context c) { return Store.get(c).prefs(); }

    /** Sets the colours that follow the wallpaper. */
    public static void apply(Context c) {
        int a = accent(c);
        Ui.ICE = a;
        Ui.ICE_SOFT = tone(a, 0.5f, 0.88f);
        Ui.BG = 0xFF0E0F11;
        Ui.BORDER_ICE = Ui.ice(0x1F);
    }

    /** The wallpaper's accent, made light enough to read on dark glass. */
    public static int accent(Context c) {
        try {
            if (Build.VERSION.SDK_INT >= 31) return c.getColor(android.R.color.system_accent1_200);
        } catch (Throwable ignored) { }
        try {
            WallpaperColors wc = WallpaperManager.getInstance(c).getWallpaperColors(WallpaperManager.FLAG_SYSTEM);
            if (wc != null) return tone(wc.getPrimaryColor().toArgb(), -1f, -1f);
        } catch (Throwable ignored) { }
        return DEFAULT_ACCENT;
    }

    /** A colour with its lightness (and saturation) pulled into a readable range; -1 keeps it within bounds. */
    static int tone(int argb, float sat, float light) {
        float[] hsl = new float[3];
        android.graphics.Color.colorToHSV(argb, hsl);           // h, s, v
        float h = hsl[0], s = hsl[1], v = hsl[2];
        // HSV -> HSL
        float l = v * (1 - s / 2f);
        float sl = (l == 0 || l == 1) ? 0 : (v - l) / Math.min(l, 1 - l);
        if (sl < 0.12f) return DEFAULT_ACCENT;                   // a grey wallpaper: keep the calm blue
        sl = sat >= 0 ? sat : Math.max(0.5f, Math.min(0.85f, sl));
        l = light >= 0 ? light : Math.max(0.66f, Math.min(0.74f, l));
        // HSL -> RGB
        float cc = (1 - Math.abs(2 * l - 1)) * sl, x = cc * (1 - Math.abs((h / 60f) % 2 - 1)), m = l - cc / 2;
        float r, g, b;
        if (h < 60) { r = cc; g = x; b = 0; } else if (h < 120) { r = x; g = cc; b = 0; } else if (h < 180) { r = 0; g = cc; b = x; }
        else if (h < 240) { r = 0; g = x; b = cc; } else if (h < 300) { r = x; g = 0; b = cc; } else { r = cc; g = 0; b = x; }
        return Color.rgb(Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255));
    }

    /** A bright wallpaper (one that wants dark text): the screens shade it more so white text stays readable. */
    public static boolean bright(Context c) {
        try {
            WallpaperColors wc = WallpaperManager.getInstance(c).getWallpaperColors(WallpaperManager.FLAG_SYSTEM);
            if (wc != null && Build.VERSION.SDK_INT >= 31) return (wc.getColorHints() & WallpaperColors.HINT_SUPPORTS_DARK_TEXT) != 0;
        } catch (Throwable ignored) { }
        return false;
    }

    /** True when the wallpaper's colours no longer match what this screen was built with. */
    public static boolean changed(Context c, int builtWith) { return accent(c) != builtWith; }

    /**
     * Moving from the old themes: if you were using Fall with your own photo, that photo becomes the phone's
     * wallpaper once, so the home screen looks the way it did. After that the wallpaper is yours to change.
     */
    public static void migrate(final Context ctx) {
        final Context c = ctx.getApplicationContext();
        final SharedPreferences sp = prefs(c);
        if (sp.getBoolean("wallMigrated3", false)) return;
        sp.edit().putBoolean("wallMigrated3", true).apply();
        final File f = new File(c.getFilesDir(), "theme_photo.jpg");
        if (!"fall".equals(sp.getString("theme", "")) || !f.exists()) return;
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Bitmap b = BitmapFactory.decodeFile(f.getAbsolutePath());
                    if (b != null) WallpaperManager.getInstance(c).setBitmap(b, null, true, WallpaperManager.FLAG_SYSTEM | WallpaperManager.FLAG_LOCK);
                } catch (Throwable ignored) { }
            }
        }).start();
    }
}
