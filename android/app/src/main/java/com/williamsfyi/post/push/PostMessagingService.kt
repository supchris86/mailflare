package com.williamsfyi.post.push

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** Firebase Cloud Messaging for Post: new-mail wake-ups from the Worker, and token changes. */
class PostMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        if (!GooglePush.deliver(applicationContext, message.data)) {
            android.util.Log.w("GooglePush", "Ignored a Firebase message that isn't for a known account")
        }
    }

    /** Firebase gave this phone a new token: register it with the Worker again. */
    override fun onNewToken(token: String) {
        InstantMailService.start(applicationContext)
    }
}
