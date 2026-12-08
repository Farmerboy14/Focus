package com.caleb.focus;

import android.service.notification.NotificationListenerService;

/**
 * Only here so Android lets Focus see and control the music that's playing (YouTube Music) for the player on the
 * home screen and on the PC. Android ties that to "notification access"; Focus doesn't read your notifications.
 */
public class MediaListener extends NotificationListenerService {
    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        Music.get(this).refresh();
    }
}
