package com.caleb.focus;

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;

/** The photo wall: swiped to from the home screen; back (or the edge swipe) goes home again. */
public class WallActivity extends Activity {
    private WallView wall;
    private final Runnable changed = new Runnable() {
        @Override public void run() { if (wall != null) wall.reload(); }
    };

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Ui.init(this);
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(0);
        getWindow().setNavigationBarColor(0);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        wall = new WallView(this);
        setContentView(wall);
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                overrideActivityTransition(OVERRIDE_TRANSITION_OPEN, R.anim.wall_in, R.anim.wall_out);
                overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, R.anim.wall_back_in, R.anim.wall_back_out);
            } catch (Throwable ignored) { }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        Wall.listen(changed);
        wall.reload();
        wall.start();
    }

    @Override
    protected void onPause() {
        Wall.unlisten(changed);
        wall.stop();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        wall.dispose();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (wall.isOpen()) { wall.close(); return; }
        super.onBackPressed();
    }
}
