package ke.co.healthfieldpharmacy.app;

import android.animation.ValueAnimator;
import android.content.Intent;
import android.graphics.Matrix;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.ImageView;

import androidx.browser.customtabs.CustomTabsClient;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * Opens the website, after a short animation of the logo and slogan. The animation ends on exactly
 * the picture the library then keeps on screen until the page is ready, so nothing jumps.
 */
public class StartActivity extends LauncherActivity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean animate;
    private boolean finished;
    private boolean visible;
    private boolean launched;

    /** Called by the library's onCreate. */
    @Override
    protected boolean shouldLaunchImmediately() {
        Intent intent = getIntent();
        // Shortcuts and links go straight to their page, and so does a phone with animations switched off.
        animate = isTaskRoot()
                && Intent.ACTION_MAIN.equals(intent.getAction())
                && intent.getData() == null
                && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled());
        return !animate;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (!animate || isFinishing()) return;
        // Chrome starts while the logo moves, so the animation costs little time.
        String browser = CustomTabsClient.getPackageName(this, null);
        if (browser != null) CustomTabsClient.connectAndInitialize(this, browser);
        setContentView(new SplashView(this));
        handler.postDelayed(() -> {
            finished = true;
            openWebsite();
        }, SplashView.DURATION);
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        openWebsite();
    }

    @Override
    protected void onPause() {
        visible = false;
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    /** Android refuses to open a screen from an app the customer has just left, so this waits for their return. */
    private void openWebsite() {
        if (!animate || !finished || !visible || launched || isFinishing()) return;
        launched = true;
        launchTwa();
    }

    /** Fits the picture to any screen, the same way SplashView draws it. */
    @Override
    protected ImageView.ScaleType getSplashImageScaleType() {
        return ImageView.ScaleType.FIT_CENTER;
    }

    @Override
    protected Matrix getSplashImageTransformationMatrix() {
        return null;
    }
}
