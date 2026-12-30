package ke.co.healthfieldpharmacy.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowInsets;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;

/** The logo grows in, then the slogan arrives word by word. All of it is cut from drawable/splash. */
final class SplashView extends View {
    static final int DURATION = 1450;

    // Parts of the 1080 x 1080 picture. Measure them again if splash.png changes.
    private static final Rect LOGO = new Rect(0, 0, 1080, 680);
    private static final Rect[] WORDS = {
            new Rect(200, 700, 429, 760), new Rect(429, 700, 675, 760), new Rect(675, 700, 890, 760)};

    private final Bitmap picture;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint statusBar = new Paint();
    private final RectF target = new RectF();
    private final DecelerateInterpolator ease = new DecelerateInterpolator(1.8f);
    private final OvershootInterpolator spring = new OvershootInterpolator(1.4f);
    private long start;

    SplashView(Context context) {
        super(context);
        picture = BitmapFactory.decodeResource(getResources(), R.drawable.splash);
        statusBar.setColor(context.getColor(R.color.status_bar));
        setBackgroundColor(context.getColor(R.color.background));
        setContentDescription(context.getString(R.string.app_name));
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        WindowInsets insets = getRootWindowInsets();
        if (insets != null) canvas.drawRect(0, 0, getWidth(), insets.getSystemWindowInsetTop(), statusBar);
        if (picture == null) return;

        long now = SystemClock.uptimeMillis();
        if (start == 0) start = now;
        long time = now - start;

        float in = part(time, 0, 550);
        draw(canvas, LOGO, 0.82f + 0.18f * spring.getInterpolation(in), Math.min(1, in * 1.6f), 0);
        for (int i = 0; i < WORDS.length; i++) {
            float word = ease.getInterpolation(part(time, 480 + i * 190, 380));
            draw(canvas, WORDS[i], 1, word, 46 * (1 - word));
        }
        if (time < DURATION) postInvalidateOnAnimation();
    }

    private static float part(long time, int from, int length) {
        return Math.max(0, Math.min(1, (time - from) / (float) length));
    }

    /** Draws one part of the picture where FIT_CENTER would put it, scaled about its own middle. */
    private void draw(Canvas canvas, Rect source, float scale, float alpha, float down) {
        float size = Math.min(getWidth(), getHeight());
        float unit = size / picture.getWidth();
        float left = (getWidth() - size) / 2;
        float top = (getHeight() - size) / 2 + down * unit;
        target.set(left + source.left * unit, top + source.top * unit, left + source.right * unit, top + source.bottom * unit);
        float middleX = target.centerX();
        float middleY = target.centerY();
        paint.setAlpha(Math.round(255 * alpha));
        canvas.save();
        canvas.scale(scale, scale, middleX, middleY);
        canvas.drawBitmap(picture, source, target, paint);
        canvas.restore();
    }
}
