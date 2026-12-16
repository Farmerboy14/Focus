package com.caleb.focus;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.BlurMaskFilter;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.animation.DecelerateInterpolator;

import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The photo wall on the phone: the PC's wall photos pinned and taped to a dark linen board behind the home screen,
 * moving with the phone. A pinned print hangs from its pin: tilt the phone and it swings round to hang straight down again; turn or
 * jolt the phone and it swings, and settles. A taped one is held at the top: turn the phone face-down, or jerk it
 * away, and its bottom edge bends off the board, then lies flat again (no wobble). Brushing a finger across a
 * pinned print swings it too; touching a taped one lifts it. Tap a print (where nothing on the home screen is over
 * it) to see it up close, drawn above everything by overlay(); swipe there for the next one; tap to put it back.
 * With no photos it draws nothing, and the phone's own wallpaper shows.
 */
final class WallView extends View implements SensorEventListener {
    private static final float BEND_MAX = (float) Math.toRadians(16), FLAT = 0.33f, CURVE = 2.35f;
    // A swing like the PC's, but held by a snug pin: it dies away quickly (about one swing back), only turns part of
    // the way to hang down, and once nearly still it sticks until something pushes it properly.
    private static final float W0 = (float) (2 * Math.PI / 1.05), DAMP = 2 / 0.26f;
    private static final float HANG = 0.45f, HANG_MAX = 0.3f, DRAG = 0.35f, STICK_ANGLE = 0.06f, STICK_SPEED = 0.05f;

    private static final class Print {
        WallLayout.Place q;
        File file;
        float aspect;
        Bitmap paper, shadow;
        float shadowPad;
        Paint pinPaint;
        Path tape;
        float theta, omega;            // a pinned print's swing (radians, about its pin, from how it was pinned)
        float lift, liftV, touch;      // a taped print's bend (0 flat .. 1)
        float[] mesh;
    }

    private final Context ctx;
    private final List<Print> prints = new ArrayList<>();
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Paint bmp = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
    private final Paint shadowPaint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Paint linen = new Paint(), light = new Paint(Paint.DITHER_FLAG), vignette = new Paint(Paint.DITHER_FLAG);
    private final Paint tapePaint = new Paint(Paint.ANTI_ALIAS_FLAG), tapeShade = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dim = new Paint(), frame = new Paint(Paint.ANTI_ALIAS_FLAG), text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private Bitmap pinShadow;
    private int top, bottom;
    private String shown = "";
    private int generation;
    private boolean started;

    // the phone's motion
    private SensorManager sm;
    private float gx = 0, gy = 9.81f, gz = 0, ax, ay, az, spin;
    private boolean ticking;
    private long last;

    // up close
    private int openIdx = -1, fromIdx = -1;
    private float open, swap = 1;
    private ValueAnimator openAnim, swapAnim;
    private final Map<String, Bitmap> full = new LinkedHashMap<String, Bitmap>(4, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, Bitmap> e) { return size() > 3; }
    };
    private final GestureDetector gestures;
    private View overlay;
    private Runnable onPhotos;
    private int under = -1;
    private float lastX, lastY;

    WallView(Context c) {
        super(c);
        ctx = c;
        text.setTypeface(Ui.MONO);
        text.setTextAlign(Paint.Align.CENTER);
        text.setTextSize(Ui.dp(c, 11));
        text.setLetterSpacing(0.18f);
        frame.setColor(0xFFF4F0E8);
        tapePaint.setColor(0xC8EEE6D2);
        tapeShade.setColor(0x22000000);
        linen.setShader(new BitmapShader(linenTile(), Shader.TileMode.REPEAT, Shader.TileMode.REPEAT));
        pinShadow = softDot(Ui.dp(c, 6));
        gestures = new GestureDetector(c, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent e) { return true; }
            @Override public boolean onSingleTapUp(MotionEvent e) {
                if (openIdx >= 0) { close(); return true; }
                int i = hit(e.getX(), e.getY());
                if (i >= 0) show(i);
                return true;
            }
            @Override public boolean onFling(MotionEvent a, MotionEvent b, float vx, float vy) {
                if (openIdx < 0 || prints.size() < 2 || Math.abs(vx) < Math.abs(vy) * 1.2f) return false;
                step(vx < 0 ? 1 : -1);
                return true;
            }
        });
        setOnApplyWindowInsetsListener(new OnApplyWindowInsetsListener() {
            @Override public WindowInsets onApplyWindowInsets(View v, WindowInsets in) {
                int t, b;
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    android.graphics.Insets s = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    t = s.top; b = s.bottom;
                } else { t = in.getSystemWindowInsetTop(); b = in.getSystemWindowInsetBottom(); }
                if (t != top || b != bottom) { top = t; bottom = b; relayout(); }
                return in;
            }
        });
    }

    // ---------- the photos ----------

    /** Reads the photos again if they changed (the PC sent some, or took some away). */
    void reload() {
        final List<File> files = Wall.photos(ctx);
        StringBuilder k = new StringBuilder();
        for (File f : files) k.append(f.getName()).append('|');
        if (k.toString().equals(shown) && !prints.isEmpty()) return;
        shown = k.toString();
        final int gen = ++generation;
        io.execute(new Runnable() {
            @Override public void run() {
                final List<Print> got = new ArrayList<>();
                for (File f : files) {
                    BitmapFactory.Options o = new BitmapFactory.Options();
                    o.inJustDecodeBounds = true;
                    BitmapFactory.decodeFile(f.getPath(), o);
                    if (o.outWidth <= 0 || o.outHeight <= 0) continue;
                    Print p = new Print();
                    p.file = f;
                    p.aspect = o.outWidth / (float) o.outHeight;
                    got.add(p);
                }
                main.post(new Runnable() {
                    @Override public void run() {
                        if (gen != generation) return;
                        closeNow();
                        prints.clear();
                        prints.addAll(got);
                        relayout();
                        if (onPhotos != null) onPhotos.run();
                    }
                });
            }
        });
    }

    @Override protected void onSizeChanged(int w, int h, int ow, int oh) {
        super.onSizeChanged(w, h, ow, oh);
        relayout();
    }

    private void relayout() {
        int W = getWidth(), H = getHeight();
        if (W == 0 || H == 0) return;
        float fx = Ui.dp(ctx, 14), fy = top + Ui.dp(ctx, 18), fw = W - 2 * fx, fh = H - fy - bottom - Ui.dp(ctx, 22);
        light.setShader(new RadialGradient(fx + fw / 2, fy + fh * 0.42f, Math.max(fw, fh) * 0.62f,
                new int[]{0x33FFDCB2, 0x12FFDCB2, 0x00FFDCB2}, new float[]{0, 0.5f, 1}, Shader.TileMode.CLAMP));
        vignette.setShader(new RadialGradient(W / 2f, H * 0.45f, (float) Math.hypot(W, H) * 0.6f,
                new int[]{0x00000000, 0x00000000, 0x80000000}, new float[]{0, 0.45f, 1}, Shader.TileMode.CLAMP));
        if (prints.isEmpty()) { invalidate(); return; }
        String[] ids = new String[prints.size()];
        float[] as = new float[prints.size()];
        for (int i = 0; i < ids.length; i++) { ids[i] = prints.get(i).file.getName(); as[i] = prints.get(i).aspect; }
        List<WallLayout.Place> places = WallLayout.layout(ids, as, fx, fy, fw, fh);
        if (places.size() != prints.size()) return;
        for (int i = 0; i < places.size(); i++) {
            Print p = prints.get(i);
            p.q = places.get(i);
            p.paper = null; p.shadow = null; p.mesh = null;
            p.theta = 0; p.omega = 0; p.lift = 0; p.liftV = 0;
            p.pinPaint = pinPaint(p.q);
            p.tape = tapePath(p.q);
        }
        draw(new ArrayList<>(prints), generation);
        invalidate();
    }

    /** Draws each print's paper and shadow off the main thread (they come up one by one). */
    private void draw(final List<Print> ps, final int gen) {
        io.execute(new Runnable() {
            @Override public void run() {
                for (final Print p : ps) {
                    if (gen != generation) return;
                    final WallLayout.Place q = p.q;
                    Bitmap photo = decode(p.file, (int) Math.max(q.w, q.ph * p.aspect) * 2);
                    final Bitmap paper = paper(q, photo);
                    if (photo != null) photo.recycle();
                    final float pad = Ui.dp(ctx, 16);
                    final Bitmap shadow = shadow(q, pad);
                    main.post(new Runnable() {
                        @Override public void run() {
                            if (gen != generation || p.q != q) return;
                            p.paper = paper; p.shadow = shadow; p.shadowPad = pad;
                            invalidate();
                        }
                    });
                }
            }
        });
    }

    private static Bitmap decode(File f, int want) {
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(f.getPath(), o);
            int s = 1;
            while (Math.max(o.outWidth, o.outHeight) / (s * 2) >= want) s *= 2;
            BitmapFactory.Options d = new BitmapFactory.Options();
            d.inSampleSize = s;
            return BitmapFactory.decodeFile(f.getPath(), d);
        } catch (Throwable t) { return null; }
    }

    /** The print as it would come out of the camera: warm white paper, the photo, a little sheen. */
    private Bitmap paper(WallLayout.Place q, Bitmap photo) {
        int w = Math.max(1, Math.round(q.w)), h = Math.max(1, Math.round(q.h));
        Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
        p.setShader(new LinearGradient(0, 0, w * 0.36f, h, new int[]{0xFFF7F4EE, 0xFFEFE9DF, 0xFFE6DFD2}, new float[]{0, 0.6f, 1}, Shader.TileMode.CLAMP));
        c.drawRoundRect(new RectF(0, 0, w, h), Ui.dp(ctx, 1.5f), Ui.dp(ctx, 1.5f), p);
        RectF ph = new RectF(q.pad, q.pad, w - q.pad, q.pad + q.ph);
        Paint f = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.DITHER_FLAG);
        f.setColor(0xFF222222);
        c.drawRect(ph, f);
        if (photo != null) {
            float ia = photo.getWidth() / (float) photo.getHeight(), ra = ph.width() / ph.height();
            float sw = photo.getWidth(), sh = photo.getHeight();
            if (ia > ra) sw = sh * ra; else sh = sw / ra;
            Rect src = new Rect(Math.round((photo.getWidth() - sw) / 2), Math.round((photo.getHeight() - sh) / 2),
                    Math.round((photo.getWidth() + sw) / 2), Math.round((photo.getHeight() + sh) / 2));
            c.drawBitmap(photo, src, ph, f);
        }
        Paint sheen = new Paint();
        sheen.setShader(new LinearGradient(ph.left, ph.top, ph.right, ph.bottom, new int[]{0x1AFFFFFF, 0x00FFFFFF, 0x00000000, 0x14000000},
                new float[]{0, 0.38f, 0.7f, 1}, Shader.TileMode.CLAMP));
        c.drawRect(ph, sheen);
        return b;
    }

    /** A soft shadow the shape of the print (drawn under it, a little down). */
    private Bitmap shadow(WallLayout.Place q, float pad) {
        int w = Math.round(q.w + 2 * pad), h = Math.round(q.h + 2 * pad);
        Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ALPHA_8);
        Canvas c = new Canvas(b);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        RectF r = new RectF(pad, pad, pad + q.w, pad + q.h);
        p.setColor(0x70000000);
        p.setMaskFilter(new BlurMaskFilter(Ui.dp(ctx, 9), BlurMaskFilter.Blur.NORMAL));
        c.drawRect(r, p);
        p.setColor(0x80000000);
        p.setMaskFilter(new BlurMaskFilter(Ui.dp(ctx, 2), BlurMaskFilter.Blur.NORMAL));
        c.drawRect(r, p);
        return b;
    }

    private Bitmap softDot(int r) {
        int s = r * 4;
        Bitmap b = Bitmap.createBitmap(s, s, Bitmap.Config.ALPHA_8);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(0x99000000);
        p.setMaskFilter(new BlurMaskFilter(r * 0.6f, BlurMaskFilter.Blur.NORMAL));
        new Canvas(b).drawCircle(s / 2f, s / 2f, r * 0.9f, p);
        return b;
    }

    private static final int[][] PINS = {
            {0xFFE6C77E, 0xFFA5793A, 0xFF6E4E22}, {0xFFD0634F, 0xFF94321F, 0xFF5C1D12}, {0xFFFBF6EA, 0xFFD9CFBA, 0xFFA89C84},
            {0xFFE6C77E, 0xFFA5793A, 0xFF6E4E22}, {0xFFA9B996, 0xFF6C7C5C, 0xFF43503A}};

    /** Where the pin is, in the print's own coordinates (its centre at 0, 0). */
    private float pinX(WallLayout.Place q) { return -q.w / 2 + q.at * q.w; }
    private float pinY(WallLayout.Place q) { return -q.h / 2 + q.pad * 0.5f; }

    private Paint pinPaint(WallLayout.Place q) {
        float r = Ui.dp(ctx, 5.5f), px = pinX(q), py = pinY(q);
        int[] c = PINS[Math.max(0, Math.min(PINS.length - 1, q.pin))];
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setShader(new RadialGradient(px - r * 0.2f, py - r * 0.25f, r * 1.2f, c, new float[]{0, 0.7f, 1}, Shader.TileMode.CLAMP));
        return p;
    }

    private Path tapePath(WallLayout.Place q) {
        float w = Math.max(q.w * 0.34f, Ui.dp(ctx, 46)), h = Ui.dp(ctx, 19);
        float[][] pts = {{0, .06f}, {.03f, 0}, {.06f, .09f}, {.09f, .01f}, {.94f, 0}, {.97f, .08f}, {1, .02f}, {.98f, .5f}, {1, .96f},
                {.96f, .91f}, {.93f, 1}, {.06f, 1}, {.03f, .92f}, {0, .99f}, {.02f, .5f}};
        Path p = new Path();
        for (int i = 0; i < pts.length; i++) {
            float x = -w / 2 + pts[i][0] * w, y = -h / 2 + pts[i][1] * h;
            if (i == 0) p.moveTo(x, y); else p.lineTo(x, y);
        }
        p.close();
        return p;
    }

    private Bitmap linenTile() {
        int N = 256;
        Bitmap b = Bitmap.createBitmap(N, N, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        c.drawColor(0xFF2A2622);
        Random R = new Random(7);
        Paint p = new Paint();
        for (int y = 0; y < N; y++) {
            float a = R.nextFloat() * 0.035f;
            p.setColor(R.nextBoolean() ? Color.argb(a, 1f, 0.925f, 0.82f) : Color.argb(a * 1.8f, 0, 0, 0));
            c.drawRect(0, y, N, y + 1, p);
        }
        for (int x = 0; x < N; x++) {
            float a = R.nextFloat() * 0.03f;
            p.setColor(R.nextBoolean() ? Color.argb(a, 1f, 0.925f, 0.82f) : Color.argb(a * 1.8f, 0, 0, 0));
            c.drawRect(x, 0, x + 1, N, p);
        }
        int[] px = new int[N * N];
        b.getPixels(px, 0, N, 0, 0, N, N);
        for (int i = 0; i < px.length; i++) {
            int v = (int) ((R.nextFloat() - 0.5f) * 18), c0 = px[i];
            int r = Math.max(0, Math.min(255, ((c0 >> 16) & 255) + v)), g = Math.max(0, Math.min(255, ((c0 >> 8) & 255) + v)), bl = Math.max(0, Math.min(255, (c0 & 255) + v));
            px[i] = 0xFF000000 | (r << 16) | (g << 8) | bl;
        }
        b.setPixels(px, 0, N, 0, 0, N, N);
        return b;
    }

    // ---------- drawing ----------

    /** Whether there are photos (the home screen shades the wall less than a wallpaper). */
    boolean hasPhotos() { return !prints.isEmpty(); }
    void onPhotos(Runnable r) { onPhotos = r; }

    /**
     * The view the up-close photo is drawn in: put it above everything else on the screen. It only takes touches
     * while a photo is up close.
     */
    View overlay() {
        if (overlay == null) overlay = new View(ctx) {
            @Override protected void onDraw(Canvas c) { if (open > 0 && openIdx >= 0) drawOpen(c); }
            @Override public boolean onTouchEvent(MotionEvent e) {
                if (openIdx < 0) return false;
                gestures.onTouchEvent(e);
                return true;
            }
        };
        return overlay;
    }

    @Override public void invalidate() {
        super.invalidate();
        if (overlay != null) overlay.invalidate();
    }

    @Override protected void onDraw(Canvas c) {
        if (prints.isEmpty()) return;
        c.drawPaint(linen);
        c.drawPaint(light);
        c.drawPaint(vignette);
        if (prints.isEmpty()) return;   // no photos: the phone's own wallpaper shows through
        float lean = Math.max(-1, Math.min(1, gx / 9.81f));
        for (int i = 0; i < prints.size(); i++) {
            if (open > 0 && (i == openIdx || (swap < 1 && i == fromIdx))) continue;
            drawPrint(c, prints.get(i), lean);
        }
        if (overlay == null && open > 0 && openIdx >= 0) drawOpen(c);
    }

    private void drawPrint(Canvas c, Print p, float lean) {
        WallLayout.Place q = p.q;
        if (q == null) return;
        float cx = q.x + q.w / 2, cy = q.y + q.h / 2, deg = (float) Math.toDegrees(p.theta);
        float px = pinX(q), py = pinY(q);
        // the shadow falls away from the light, a little further when the paper comes off the board
        if (p.shadow != null) {
            float d = Ui.dp(ctx, 5) * (1 + p.lift * 1.6f);
            c.save();
            c.translate(cx - lean * Ui.dp(ctx, 4), cy + d);
            c.rotate(q.rot);
            if (q.pinned) c.rotate(deg, px, py);
            shadowPaint.setAlpha((int) (255 * Math.max(0.55f, 1 - p.lift * 0.25f)));
            c.drawBitmap(p.shadow, -q.w / 2 - p.shadowPad, -q.h / 2 - p.shadowPad, shadowPaint);
            c.restore();
        }
        c.save();
        c.translate(cx, cy);
        c.rotate(q.rot);
        if (p.paper == null) {
            Paint blank = new Paint(Paint.ANTI_ALIAS_FLAG);
            blank.setColor(0xFFEFE9DF);
            if (q.pinned) c.rotate(deg, px, py);
            c.drawRect(-q.w / 2, -q.h / 2, q.w / 2, q.h / 2, blank);
        } else if (q.pinned) {
            c.rotate(deg, px, py);
            c.drawBitmap(p.paper, -q.w / 2, -q.h / 2, bmp);
        } else if (p.lift < 0.002f) {
            c.drawBitmap(p.paper, -q.w / 2, -q.h / 2, bmp);
        } else {
            c.drawBitmapMesh(p.paper, MW, MH, bend(p), 0, null, 0, bmp);
        }
        c.restore();
        // what holds it up stays where it is
        c.save();
        c.translate(cx, cy);
        c.rotate(q.rot);
        if (q.pinned) {
            float r = Ui.dp(ctx, 5.5f);
            c.drawBitmap(pinShadow, px + r * 0.45f - pinShadow.getWidth() / 2f, py + r * 0.7f - pinShadow.getHeight() / 2f, shadowPaint);
            c.drawCircle(px, py, r, p.pinPaint);
        } else {
            c.translate(-q.w / 2 + q.at * q.w, -q.h / 2 + Ui.dp(ctx, 2));
            c.rotate(q.tape);
            c.save();
            c.translate(0, Ui.dp(ctx, 1));
            c.drawPath(p.tape, tapeShade);
            c.restore();
            c.drawPath(p.tape, tapePaint);
        }
        c.restore();
    }

    private static final int MW = 4, MH = 30;

    /**
     * A taped print bent off the board as one sheet: flat for the top third by the tape, then turning toward you
     * more and more down to the bottom edge, seen in perspective. The mesh's rows are even steps down the paper.
     */
    private float[] bend(Print p) {
        WallLayout.Place q = p.q;
        if (p.mesh == null) p.mesh = new float[(MW + 1) * (MH + 1) * 2];
        float w = q.w, h = q.h, D = h * 1.9f, s0 = h * FLAT, theta = BEND_MAX * Math.min(1.25f, p.lift);
        int sub = 6;
        float y = 0, z = 0, ds = h / (MH * sub);
        float[] m = p.mesh;
        for (int j = 0; j <= MH; j++) {
            if (j > 0) for (int k = 0; k < sub; k++) {
                float sm = ((j - 1) * sub + k + 0.5f) * ds, u = sm > s0 ? (sm - s0) / (h - s0) : 0;
                double a = theta * Math.pow(u, CURVE);
                y += (float) Math.cos(a) * ds;
                z += (float) Math.sin(a) * ds;
            }
            float kk = D / (D - z);
            for (int i = 0; i <= MW; i++) {
                int o = (j * (MW + 1) + i) * 2;
                m[o] = (i * w / MW - w / 2) * kk;
                m[o + 1] = (y - h / 2) * kk;
            }
        }
        return m;
    }

    // ---------- the phone moving ----------

    void start() {
        if (started) return;
        started = true;
        sm = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        if (sm == null) return;
        Sensor g = sm.getDefaultSensor(Sensor.TYPE_GRAVITY);
        if (g == null) g = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (g != null) sm.registerListener(this, g, SensorManager.SENSOR_DELAY_GAME);
        Sensor la = sm.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
        if (la != null) sm.registerListener(this, la, SensorManager.SENSOR_DELAY_GAME);
        Sensor gy = sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
        if (gy != null) sm.registerListener(this, gy, SensorManager.SENSOR_DELAY_GAME);
    }

    void stop() {
        started = false;
        if (sm != null) sm.unregisterListener(this);
        ticking = false;
    }

    void dispose() { stop(); io.shutdownNow(); }

    private long gyroAt;

    @Override public void onSensorChanged(SensorEvent e) {
        int t = e.sensor.getType();
        if (t == Sensor.TYPE_GRAVITY) { gx = e.values[0]; gy = e.values[1]; gz = e.values[2]; }
        else if (t == Sensor.TYPE_ACCELEROMETER) { gx += (e.values[0] - gx) * 0.15f; gy += (e.values[1] - gy) * 0.15f; gz += (e.values[2] - gz) * 0.15f; }
        else if (t == Sensor.TYPE_LINEAR_ACCELERATION) { ax = e.values[0]; ay = e.values[1]; az = e.values[2]; }
        else if (t == Sensor.TYPE_GYROSCOPE) {
            // the phone turning under the prints: they keep hanging the way they were, so on screen they turn back
            if (gyroAt != 0) spin += e.values[2] * Math.min(0.05f, (e.timestamp - gyroAt) / 1e9f);
            gyroAt = e.timestamp;
        }
        if (!ticking && (Math.abs(spin) > 0.002f || Math.abs(ax) + Math.abs(ay) + Math.abs(az) > 0.25f || unsettled())) tick();
    }

    @Override public void onAccuracyChanged(Sensor s, int a) { }

    private float hangTarget() {
        // gravity on the screen: where "down" is. A pinned print turns most of the way round to hang down.
        float target = (float) Math.atan2(gx, gy) * HANG;
        return Math.max(-HANG_MAX, Math.min(HANG_MAX, target));
    }
    private float liftTarget(Print p) {
        // face-down, the paper falls away from the board; face-up or upright it lies on it
        return Math.max(0, Math.min(0.9f, -gz / 9.81f * 0.95f)) + p.touch;
    }

    private boolean unsettled() {
        float target = hangTarget();
        for (Print p : prints) {
            if (p.q == null) continue;
            if (p.q.pinned) { if (Math.abs(p.omega) > 0.003f || Math.abs(p.theta - target) > STICK_ANGLE) return true; }
            else if (Math.abs(p.liftV) > 0.003f || Math.abs(p.lift - Math.min(1.25f, liftTarget(p))) > 0.003f) return true;
        }
        return false;
    }

    private void tick() {
        if (ticking) return;
        ticking = true;
        last = SystemClock.uptimeMillis();
        postOnAnimation(frameStep);
    }

    private final Runnable frameStep = new Runnable() {
        @Override public void run() {
            if (!ticking) return;
            long now = SystemClock.uptimeMillis();
            float dt = Math.min(0.05f, Math.max(0.001f, (now - last) / 1000f));
            last = now;
            physics(dt);
            invalidate();
            if (started && (unsettled() || Math.abs(spin) > 0.002f)) postOnAnimation(this);
            else ticking = false;
        }
    };

    private void physics(float dt) {
        float target = hangTarget();
        float strength = Math.min(1, (float) Math.hypot(gx, gy) / 9.81f);   // lying flat, they barely hang
        float turn = spin;
        spin = 0;
        float shake = Math.abs(ax) + Math.abs(ay);
        for (Print p : prints) {
            if (p.q == null) continue;
            if (p.q.pinned) {
                p.theta += turn * DRAG;   // the pin drags it round with the board, mostly
                // stuck: nearly still and close enough to where it hangs, it stays put
                if (Math.abs(p.omega) < STICK_SPEED && Math.abs(p.theta - target) < STICK_ANGLE && Math.abs(ax) < 1.2f) { p.omega = 0; continue; }
                // swings like a pendulum toward hanging down; a jolt sideways swings the bottom the other way
                float acc = -W0 * W0 * strength * (float) Math.sin(p.theta - target) - DAMP * p.omega + ax * 2.2f * (float) Math.cos(p.theta);
                p.omega += acc * dt;
                p.omega = Math.max(-5, Math.min(5, p.omega));
                p.theta += p.omega * dt;
                if (Math.abs(p.theta) > 0.5f) { p.theta = Math.signum(p.theta) * 0.5f; p.omega = 0; }
            } else {
                // no wobble: it eases to where it should be (critically damped); a jerk away from you lifts it a moment
                float want = Math.min(1.25f, liftTarget(p)), k = 70;
                float acc = k * (want - p.lift) - 2 * (float) Math.sqrt(k) * p.liftV + Math.max(0, -az) * 1.1f + shake * 0.12f;
                p.liftV += acc * dt;
                p.lift += p.liftV * dt;
                if (p.lift < 0) { p.lift = 0; p.liftV = 0; }
                if (p.lift > 1.25f) { p.lift = 1.25f; p.liftV = 0; }
            }
        }
        // the linear acceleration is a moment's jolt: let it fade if no new reading comes
        ax *= 0.6f; ay *= 0.6f; az *= 0.6f;
    }

    // ---------- touch ----------

    private int hit(float x, float y) {
        for (int i = prints.size() - 1; i >= 0; i--) {
            WallLayout.Place q = prints.get(i).q;
            if (q == null) continue;
            double a = -Math.toRadians(q.rot);
            float dx = x - (q.x + q.w / 2), dy = y - (q.y + q.h / 2);
            float lx = (float) (dx * Math.cos(a) - dy * Math.sin(a)), ly = (float) (dx * Math.sin(a) + dy * Math.cos(a));
            if (Math.abs(lx) <= q.w / 2 && Math.abs(ly) <= q.h / 2) return i;
        }
        return -1;
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        gestures.onTouchEvent(e);
        if (openIdx >= 0) return true;
        int act = e.getActionMasked();
        float x = e.getX(), y = e.getY();
        if (act == MotionEvent.ACTION_DOWN) {
            under = hit(x, y);
            if (under >= 0 && !prints.get(under).q.pinned) { prints.get(under).touch = 0.55f; tick(); }
        } else if (act == MotionEvent.ACTION_MOVE) {
            int i = hit(x, y);
            if (i != under) {
                if (under >= 0) { prints.get(under).touch = 0; }
                if (i >= 0 && !prints.get(i).q.pinned) prints.get(i).touch = 0.55f;
                under = i;
                tick();
            }
            // brushing a finger across a pinned print pushes it: to the right, its bottom swings right
            if (i >= 0 && prints.get(i).q.pinned) {
                Print p = prints.get(i);
                p.omega = Math.max(-4, Math.min(4, p.omega - (x - lastX) / p.q.h * 6f));
                tick();
            }
        } else if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) {
            for (Print p : prints) p.touch = 0;
            under = -1;
            tick();
        }
        lastX = x; lastY = y;
        return true;
    }

    // ---------- up close ----------

    boolean isOpen() { return openIdx >= 0; }

    private void show(int i) {
        if (i < 0 || i >= prints.size() || prints.get(i).q == null) return;
        Print p = prints.get(i);
        p.touch = 0; p.lift = 0; p.liftV = 0;
        openIdx = i; fromIdx = -1; swap = 1;
        loadFull(i);
        loadFull((i + 1) % prints.size());
        animateOpen(1);
    }

    void close() {
        if (openIdx < 0) return;
        animateOpen(0);
    }

    private void closeNow() {
        if (openAnim != null) openAnim.cancel();
        if (swapAnim != null) swapAnim.cancel();
        openIdx = -1; fromIdx = -1; open = 0; swap = 1;
    }

    private void step(int d) {
        if (openIdx < 0 || prints.size() < 2) return;
        fromIdx = openIdx;
        openIdx = (openIdx + d + prints.size()) % prints.size();
        loadFull(openIdx);
        loadFull((openIdx + d + prints.size()) % prints.size());
        if (swapAnim != null) swapAnim.cancel();
        swapAnim = ValueAnimator.ofFloat(0, 1);
        swapAnim.setDuration(300);
        swapAnim.setInterpolator(new DecelerateInterpolator());
        swapAnim.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator a) {
                swap = (Float) a.getAnimatedValue();
                if (swap >= 1) fromIdx = -1;
                invalidate();
            }
        });
        swap = 0;
        swapAnim.start();
    }

    private void animateOpen(final float to) {
        if (openAnim != null) openAnim.cancel();
        openAnim = ValueAnimator.ofFloat(open, to);
        openAnim.setDuration(to > 0 ? 420 : 380);
        openAnim.setInterpolator(new DecelerateInterpolator(1.6f));
        openAnim.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator a) {
                open = (Float) a.getAnimatedValue();
                if (to == 0 && open <= 0.0001f) { open = 0; openIdx = -1; fromIdx = -1; swap = 1; }
                invalidate();
            }
        });
        openAnim.start();
    }

    private void loadFull(int i) {
        final Print p = prints.get(i);
        final String k = p.file.getName();
        if (full.containsKey(k)) return;
        final int want = Math.max(getWidth(), getHeight());
        io.execute(new Runnable() {
            @Override public void run() {
                final Bitmap b = decode(p.file, want);
                if (b == null) return;
                main.post(new Runnable() { @Override public void run() { full.put(k, b); invalidate(); } });
            }
        });
    }

    /** Where print i's photo is on the wall right now: centre x, y, width, and turn (degrees). */
    private float[] onWall(int i) {
        Print p = prints.get(i);
        WallLayout.Place q = p.q;
        double rot = Math.toRadians(q.rot);
        // the photo's centre in the print, turned with its swing about the pin
        float lx = 0, ly = -q.h / 2 + q.pad + q.ph / 2;
        float turn = q.pinned ? p.theta : 0;
        if (q.pinned) {
            float px = pinX(q), py = pinY(q);
            float dx = lx - px, dy = ly - py;
            lx = px + (float) (dx * Math.cos(turn) - dy * Math.sin(turn));
            ly = py + (float) (dx * Math.sin(turn) + dy * Math.cos(turn));
        }
        float cx = q.x + q.w / 2 + (float) (lx * Math.cos(rot) - ly * Math.sin(rot));
        float cy = q.y + q.h / 2 + (float) (lx * Math.sin(rot) + ly * Math.cos(rot));
        return new float[]{cx, cy, q.w - 2 * q.pad, q.rot + (float) Math.toDegrees(turn)};
    }

    /** Up close: as big as fits, a little above the middle. */
    private float[] upClose(int i) {
        float a = prints.get(i).aspect, W = getWidth(), H = getHeight();
        float w = W * 0.9f, h = w / a, maxH = (H - top - bottom) * 0.78f;
        if (h > maxH) { h = maxH; w = h * a; }
        return new float[]{W / 2, top + (H - top - bottom) * 0.47f, w, 0};
    }

    private void drawOpen(Canvas c) {
        dim.setColor(Color.argb((int) (190 * open), 12, 10, 9));
        c.drawPaint(dim);
        float e = open;
        if (fromIdx >= 0 && swap < 1) drawPhoto(c, fromIdx, e, 1 - swap, upClose(fromIdx));
        float[] to = upClose(openIdx);
        if (fromIdx >= 0 && swap < 1) {
            float[] a = upClose(fromIdx);
            to = new float[]{to[0], to[1], a[2] + (to[2] - a[2]) * swap, 0};
        }
        drawPhoto(c, openIdx, e, fromIdx >= 0 && swap < 1 ? swap : 1, to);
        text.setColor(Color.argb((int) (150 * open), 255, 255, 255));
        c.drawText((openIdx + 1) + " OF " + prints.size(), getWidth() / 2f, getHeight() - bottom - Ui.dp(ctx, 26), text);
    }

    private void drawPhoto(Canvas c, int i, float e, float alpha, float[] to) {
        float[] from = onWall(i);
        float cx = from[0] + (to[0] - from[0]) * e, cy = from[1] + (to[1] - from[1]) * e;
        float w = from[2] + (to[2] - from[2]) * e, rot = from[3] * (1 - e);
        Print p = prints.get(i);
        float h = w / p.aspect;
        float b = Ui.dp(ctx, 8) * (w / Math.max(1, to[2])) * e + p.q.pad * (1 - e);
        Bitmap bm = full.get(p.file.getName());
        c.save();
        c.translate(cx, cy);
        c.rotate(rot);
        frame.setAlpha((int) (255 * alpha));
        c.drawRect(-w / 2 - b, -h / 2 - b, w / 2 + b, h / 2 + b, frame);
        bmp.setAlpha((int) (255 * alpha));
        RectF dst = new RectF(-w / 2, -h / 2, w / 2, h / 2);
        if (bm != null) c.drawBitmap(bm, null, dst, bmp);
        else if (p.paper != null) {
            WallLayout.Place q = p.q;
            c.drawBitmap(p.paper, new Rect(Math.round(q.pad), Math.round(q.pad), Math.round(q.w - q.pad), Math.round(q.pad + q.ph)), dst, bmp);
        }
        bmp.setAlpha(255);
        c.restore();
    }
}
