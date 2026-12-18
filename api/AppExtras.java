package com.atclive.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.TextUtils;
import android.text.style.ForegroundColorSpan;
import android.text.style.ReplacementSpan;
import android.text.style.StyleSpan;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.database.ChildEventListener;
import com.google.firebase.database.DataSnapshot;
import com.google.firebase.database.DatabaseError;
import com.google.firebase.database.Query;
import com.google.firebase.database.ValueEventListener;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

import com.opensource.svgaplayer.SVGACallback;
import com.opensource.svgaplayer.SVGADrawable;
import com.opensource.svgaplayer.SVGAImageView;
import com.opensource.svgaplayer.SVGAParser;
import com.opensource.svgaplayer.SVGAVideoEntity;

// Extra screens and helpers: ban screen, daily check-in, rewards, shop,
// frames, monthly host numbers and approve host by ID.
final class AppExtras {

    static final String COINS_URL = "https://atclive-token-server.vercel.app/api/coins";

    private static final int PINK = 0xFFFF1681;
    private static final int DARK = 0xFF100920;
    private static final int PURPLE = 0xFF24143C;
    private static final int BOX = 0xFF12071F;
    private static final int BORDER = 0xFFA43BE8;
    private static final int MUTED = 0xFFBBB0D0;
    private static final int GOLD = 0xFFE8B84A;
    private static final int WHITE = Color.WHITE;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Map<String, Bitmap> IMAGES = new HashMap<>();

    interface Done {
        void done(int code, JSONObject json);
    }

    interface CoinsChanged {
        void coins(int coins);
    }

    interface Pick {
        void pick(String uid, String name);
    }

    private AppExtras() {
    }

    // ---------- small helpers ----------

    static String deviceId(Context context) {
        try {
            String id = Settings.Secure.getString(context.getContentResolver(),
                    Settings.Secure.ANDROID_ID);
            return id == null ? "" : id;
        } catch (RuntimeException error) {
            return "";
        }
    }

    private static int dp(Context c, int value) {
        return Math.round(value * c.getResources().getDisplayMetrics().density);
    }

    private static GradientDrawable bg(Context c, int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(c, radius));
        return d;
    }

    private static GradientDrawable outline(Context c, int fill, int stroke, int radius) {
        GradientDrawable d = bg(c, fill, radius);
        d.setStroke(dp(c, 2), stroke);
        return d;
    }

    private static TextView text(Context c, String value, int size, int color) {
        TextView view = new TextView(c);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setGravity(Gravity.CENTER);
        return view;
    }

    private static TextView button(Context c, String value, int color) {
        TextView b = text(c, value, 15, WHITE);
        b.setTypeface(null, Typeface.BOLD);
        b.setPadding(dp(c, 16), dp(c, 12), dp(c, 16), dp(c, 12));
        b.setBackground(bg(c, color, 24));
        return b;
    }

    private static void toast(Activity a, String value) {
        Toast.makeText(a, value, Toast.LENGTH_SHORT).show();
    }

    private static boolean gone(Activity a) {
        return a.isFinishing() || a.isDestroyed();
    }

    // ---------- coin server ----------

    static void call(Activity a, JSONObject body, Done callback) {
        FirebaseUser user;
        try {
            user = FirebaseAuth.getInstance().getCurrentUser();
        } catch (RuntimeException | LinkageError error) {
            user = null;
        }
        if (user == null) {
            callback.done(-1, null);
            return;
        }
        user.getIdToken(false).addOnCompleteListener(task -> {
            if (!task.isSuccessful() || task.getResult() == null
                    || task.getResult().getToken() == null) {
                callback.done(-1, null);
                return;
            }
            final String idToken = task.getResult().getToken();
            new Thread(() -> {
                HttpURLConnection conn = null;
                int code = -1;
                JSONObject json = null;
                try {
                    body.put("idToken", idToken);
                    body.put("deviceId", deviceId(a));
                    conn = (HttpURLConnection) new URL(COINS_URL).openConnection();
                    conn.setRequestMethod("POST");
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(20000);
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    conn.setDoOutput(true);
                    OutputStream out = conn.getOutputStream();
                    out.write(body.toString().getBytes("UTF-8"));
                    out.close();
                    code = conn.getResponseCode();
                    InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    if (in != null) {
                        BufferedReader reader = new BufferedReader(new InputStreamReader(in, "UTF-8"));
                        StringBuilder sb = new StringBuilder();
                        String line;
                        while ((line = reader.readLine()) != null) {
                            sb.append(line);
                        }
                        reader.close();
                        json = new JSONObject(sb.toString());
                    }
                } catch (Exception error) {
                    Log.e("ATCLIVE", "Extras call failed", error);
                } finally {
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
                final int finalCode = code;
                final JSONObject finalJson = json;
                MAIN.post(() -> {
                    if (!gone(a)) {
                        callback.done(finalCode, finalJson);
                    }
                });
            }).start();
        });
    }

    static void action(Activity a, String action, Done callback) {
        try {
            JSONObject body = new JSONObject();
            body.put("action", action);
            call(a, body, callback);
        } catch (Exception error) {
            callback.done(-1, null);
        }
    }

    // ---------- pictures from a link (shop items, frames) ----------

    static void loadImage(String url, ImageView view) {
        if (url == null || !url.startsWith("https://")) {
            return;
        }
        if (isSvga(url)) {
            loadSvga(view.getContext(), url, view);
            return;
        }
        Bitmap cached = IMAGES.get(url);
        if (cached != null) {
            view.setImageBitmap(cached);
            return;
        }
        view.setTag(url);
        new Thread(() -> {
            Bitmap bitmap = null;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(15000);
                if (conn.getResponseCode() == 200 && conn.getContentLength() < 3000000) {
                    InputStream in = conn.getInputStream();
                    bitmap = BitmapFactory.decodeStream(in);
                    in.close();
                }
            } catch (Exception | OutOfMemoryError error) {
                Log.e("ATCLIVE", "Image load failed", error);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
            final Bitmap result = bitmap;
            MAIN.post(() -> {
                if (result == null) {
                    return;
                }
                IMAGES.put(url, result);
                if (url.equals(view.getTag())) {
                    view.setImageBitmap(result);
                }
            });
        }).start();
    }

    // ---------- SVGA animations (moving frames, entries, VIP) ----------

    private interface SvgaDone {
        void done(SVGAVideoEntity item);
    }

    private static final Map<String, SVGAVideoEntity> SVGAS = new HashMap<>();

    static boolean isSvga(String url) {
        if (url == null) {
            return false;
        }
        String u = url.toLowerCase(Locale.US);
        return u.endsWith(".svga") || u.contains(".svga?") || u.contains(".svga&");
    }

    // a picture view that can also play SVGA
    static ImageView pictureView(Context c) {
        SVGAImageView v = new SVGAImageView(c);
        v.setScaleType(ImageView.ScaleType.FIT_CENTER);
        return v;
    }

    private static void fetchSvga(Context c, String url, SvgaDone done) {
        SVGAVideoEntity cached = SVGAS.get(url);
        if (cached != null) {
            done.done(cached);
            return;
        }
        try {
            new SVGAParser(c.getApplicationContext()).decodeFromURL(new URL(url), new SVGAParser.ParseCompletion() {
                @Override
                public void onComplete(SVGAVideoEntity item) {
                    MAIN.post(() -> {
                        SVGAS.put(url, item);
                        done.done(item);
                    });
                }

                @Override
                public void onError() {
                    MAIN.post(() -> done.done(null));
                }
            }, (SVGAParser.PlayCallback) null);
        } catch (Exception | LinkageError error) {
            Log.e("ATCLIVE", "SVGA load failed", error);
            done.done(null);
        }
    }

    // shop, profile frame, VIP chip: loops forever (a plain ImageView gets the first picture)
    private static void loadSvga(Context c, String url, ImageView view) {
        view.setTag(url);
        fetchSvga(c, url, item -> {
            if (item == null || !url.equals(view.getTag())) {
                return;
            }
            try {
                if (view instanceof SVGAImageView) {
                    SVGAImageView sv = (SVGAImageView) view;
                    sv.setLoops(0);
                    sv.setVideoItem(item);
                    sv.startAnimation();
                } else {
                    view.setImageDrawable(new SVGADrawable(item));
                }
            } catch (RuntimeException | LinkageError error) {
                Log.e("ATCLIVE", "SVGA play failed", error);
            }
        });
    }

    // frame on top of a round avatar: the picture, or a gold ring if there is no picture
    static void frameOver(Context c, FrameLayout avatar, JSONObject frame, int size) {
        if (frame == null) {
            return;
        }
        String image = frame.optString("image", "");
        if (image.startsWith("https://")) {
            ImageView view = pictureView(c);
            int big = Math.round(size * 1.3f);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(big, big, Gravity.CENTER);
            avatar.setClipChildren(false);
            if (avatar.getParent() instanceof android.view.ViewGroup) {
                ((android.view.ViewGroup) avatar.getParent()).setClipChildren(false);
            }
            avatar.addView(view, lp);
            loadImage(image, view);
        } else {
            View ring = new View(c);
            GradientDrawable g = new GradientDrawable();
            g.setShape(GradientDrawable.OVAL);
            g.setColor(0x00000000);
            g.setStroke(dp(c, 4), GOLD);
            ring.setBackground(g);
            avatar.addView(ring, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        }
    }

    // ---------- looks of other people: equipped frame + VIP (seats, live host, stage guest) ----------

    private static final Map<String, JSONObject> LOOKS = new HashMap<>();
    private static final Map<String, Long> LOOK_TIME = new HashMap<>();
    private static final java.util.HashSet<String> LOOK_PENDING = new java.util.HashSet<>();

    // { frame: {image}, vip: {name, image} } or null when not loaded yet
    static JSONObject lookOf(String uid) {
        return uid == null ? null : LOOKS.get(uid);
    }

    // load looks for these people (each one at most once a minute), then run after
    static void fetchLooks(Activity a, java.util.Collection<String> uids, Runnable after) {
        long now = System.currentTimeMillis();
        JSONArray need = new JSONArray();
        for (String u : uids) {
            if (u == null || u.isEmpty() || LOOK_PENDING.contains(u)) {
                continue;
            }
            Long t = LOOK_TIME.get(u);
            if (t != null && now - t < 60000) {
                continue;
            }
            need.put(u);
            LOOK_PENDING.add(u);
            if (need.length() >= 30) {
                break;
            }
        }
        if (need.length() == 0) {
            return;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("action", "looks");
            body.put("uids", need);
            call(a, body, (code, json) -> {
                long done = System.currentTimeMillis();
                JSONObject map = json == null ? null : json.optJSONObject("looks");
                for (int i = 0; i < need.length(); i++) {
                    String u = need.optString(i);
                    LOOK_PENDING.remove(u);
                    if (code == 200) {
                        LOOK_TIME.put(u, done);
                        JSONObject one = map == null ? null : map.optJSONObject(u);
                        LOOKS.put(u, one == null ? new JSONObject() : one);
                    }
                }
                if (code == 200 && after != null) {
                    after.run();
                }
            });
        } catch (Exception error) {
            for (int i = 0; i < need.length(); i++) {
                LOOK_PENDING.remove(need.optString(i));
            }
        }
    }

    static String frameImage(JSONObject look) {
        JSONObject f = look == null ? null : look.optJSONObject("frame");
        String img = f == null ? "" : f.optString("image", "");
        return img.startsWith("https://") ? img : "";
    }

    static String vipName(JSONObject look) {
        JSONObject v = look == null ? null : look.optJSONObject("vip");
        return v == null ? "" : v.optString("name", "VIP");
    }

    // small coloured VIP label (seat, live pill, stage guest)
    static void showVip(TextView view, JSONObject look) {
        if (view == null) {
            return;
        }
        String name = vipName(look);
        if (name.isEmpty()) {
            view.setVisibility(View.GONE);
            return;
        }
        view.setText(name);
        view.setBackground(bg(view.getContext(), badgeColor(name), 8));
        view.setVisibility(View.VISIBLE);
    }

    // a frame picture (PNG or moving SVGA) drawn over an avatar; empty link hides it
    static void showFrame(ImageView view, String image) {
        if (view == null) {
            return;
        }
        if (image == null || image.isEmpty()) {
            if (view.getTag() != null) {
                view.setTag(null);
                try {
                    if (view instanceof SVGAImageView) {
                        ((SVGAImageView) view).stopAnimation(true);
                    }
                } catch (RuntimeException | LinkageError ignored) {
                }
                view.setImageDrawable(null);
            }
            view.setVisibility(View.GONE);
            return;
        }
        view.setVisibility(View.VISIBLE);
        if (!image.equals(view.getTag())) {
            loadImage(image, view);
        }
    }

    // ---------- banners (set from the dashboard, turn one after another) ----------

    interface BannerTap {
        void tap(String link);
    }

    // null when the dashboard has no banners
    static FrameLayout bannerSlider(Activity a, int width, int height, int radiusDp, BannerTap tap) {
        return bannerSlider(a, width, height, radiusDp, tap, 4000);
    }

    // banners turn one after another: the dashboard ones, then "top of the week" (made by the server)
    static FrameLayout bannerSlider(Activity a, int width, int height, int radiusDp, BannerTap tap, int everyMs) {
        JSONArray list = AppIcons.banners(a);
        if (list == null || list.length() == 0) {
            return null;
        }
        final FrameLayout box = new FrameLayout(a);
        box.setBackground(bg(a, 0x33000000, radiusDp));
        box.setClipToOutline(true);
        final ArrayList<View> slides = new ArrayList<>();
        final ArrayList<View> dots = new ArrayList<>();
        LinearLayout dotRow = new LinearLayout(a);
        dotRow.setGravity(Gravity.CENTER);
        for (int i = 0; i < list.length(); i++) {
            JSONObject b = list.optJSONObject(i);
            if (b == null) {
                continue;
            }
            final String link = b.optString("link", "");
            JSONObject top = b.optJSONObject("top");
            View pic;
            if (top != null) {
                pic = topSlide(a, top);
            } else {
                ImageView image = pictureView(a);
                image.setScaleType(ImageView.ScaleType.CENTER_CROP);
                loadImage(b.optString("image", ""), image);
                pic = image;
            }
            pic.setOnClickListener(v -> {
                if (tap != null && !link.isEmpty()) {
                    tap.tap(link);
                }
            });
            pic.setAlpha(slides.isEmpty() ? 1f : 0f);
            box.addView(pic, new FrameLayout.LayoutParams(-1, -1));
            slides.add(pic);
            View dot = new View(a);
            dot.setBackground(bg(a, 0xFFFFFFFF, 4));
            dot.setAlpha(dots.isEmpty() ? 1f : 0.4f);
            LinearLayout.LayoutParams dl = new LinearLayout.LayoutParams(dp(a, 6), dp(a, 6));
            dl.setMargins(dp(a, 2), 0, dp(a, 2), 0);
            dotRow.addView(dot, dl);
            dots.add(dot);
        }
        if (slides.isEmpty()) {
            return null;
        }
        slides.get(0).bringToFront();
        if (slides.size() > 1) {
            // dots in the bottom right corner, away from the banner text
            dotRow.setGravity(Gravity.END);
            FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
            dlp.bottomMargin = dp(a, 4);
            dlp.rightMargin = dp(a, 10);
            box.addView(dotRow, dlp);
            final int[] at = {0};
            final Runnable[] turn = new Runnable[1];
            turn[0] = () -> {
                if (gone(a) || !box.isAttachedToWindow()) {
                    return;
                }
                int from = at[0];
                at[0] = (from + 1) % slides.size();
                slides.get(from).animate().alpha(0f).setDuration(500).start();
                slides.get(at[0]).animate().alpha(1f).setDuration(500).start();
                slides.get(at[0]).bringToFront();
                dotRow.bringToFront();
                dots.get(from).setAlpha(0.4f);
                dots.get(at[0]).setAlpha(1f);
                MAIN.postDelayed(turn[0], everyMs);
            };
            box.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
                @Override
                public void onViewAttachedToWindow(View v) {
                    MAIN.removeCallbacks(turn[0]);
                    MAIN.postDelayed(turn[0], everyMs);
                }

                @Override
                public void onViewDetachedFromWindow(View v) {
                    MAIN.removeCallbacks(turn[0]);
                }
            });
        }
        box.setLayoutParams(new LinearLayout.LayoutParams(width, height));
        return box;
    }

    // "top of the week" banner: colors, crowned round photo, title, name, numbers (fits any size)
    private static View topSlide(Activity a, JSONObject t) {
        String kind = t.optString("kind", "host");
        int[] colors = "sender".equals(kind) ? new int[] {0xFF965008, 0xFFE6A01E}
                : "agency".equals(kind) ? new int[] {0xFF145AB4, 0xFF1EAA96}
                : "gamer".equals(kind) ? new int[] {0xFF1E783C, 0xFF78C828}
                : "room".equals(kind) ? new int[] {0xFFB4143C, 0xFFF0643C}
                : new int[] {0xFF781EBE, 0xFFE62878};
        FrameLayout slide = new FrameLayout(a);
        slide.setBackground(new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, colors));
        TopPhoto photo = new TopPhoto(a, t.optString("name", "A"));
        // photo box: round photo, and the person's own frame (from the Store) on top when they have one
        FrameLayout photoBox = new FrameLayout(a);
        photoBox.setClipChildren(false);
        slide.setClipChildren(false);
        photoBox.addView(photo);
        ImageView frame = pictureView(a);
        frame.setVisibility(View.GONE);
        photoBox.addView(frame);
        slide.addView(photoBox);
        LinearLayout texts = new LinearLayout(a);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(a);
        title.setText(t.optString("title", ""));
        title.setTextColor(0xFFFFE678);
        title.setTypeface(null, Typeface.BOLD);
        title.setSingleLine(true);
        TextView name = new TextView(a);
        name.setText(t.optString("name", ""));
        name.setTextColor(0xFFFFFFFF);
        name.setTypeface(null, Typeface.BOLD);
        name.setSingleLine(true);
        name.setEllipsize(TextUtils.TruncateAt.END);
        TextView sub = new TextView(a);
        sub.setText(t.optString("sub", ""));
        sub.setTextColor(0xFFFFF0DC);
        sub.setTypeface(null, Typeface.BOLD);
        sub.setSingleLine(true);
        // ID, then the badges: VIP (from the Store), Agency, Reseller, Host
        LinearLayout subRow = new LinearLayout(a);
        subRow.setGravity(Gravity.CENTER_VERTICAL);
        subRow.addView(sub);
        ArrayList<TextView> chips = new ArrayList<>();
        JSONArray badges = t.optJSONArray("badges");
        for (int i = 0; badges != null && i < badges.length() && i < 4; i++) {
            chips.add(topChip(a, subRow, badges.optString(i)));
        }
        texts.addView(title);
        texts.addView(name);
        texts.addView(subRow);
        slide.addView(texts);
        // sizes follow the banner height, so the small room banner is the same picture, smaller
        slide.addOnLayoutChangeListener((v, l, tp, r, b, ol, ot, or, ob) -> {
            int h = b - tp;
            if (h <= 0 || h == ob - ot) {
                return;
            }
            int side = Math.round(h * 0.74f);
            FrameLayout.LayoutParams pl = new FrameLayout.LayoutParams(side, side, Gravity.CENTER_VERTICAL);
            pl.leftMargin = Math.round(h * 0.14f);
            photoBox.setLayoutParams(pl);
            photo.setLayoutParams(new FrameLayout.LayoutParams(side, side, Gravity.CENTER));
            int big = Math.round(side * 1.3f);
            frame.setLayoutParams(new FrameLayout.LayoutParams(big, big, Gravity.CENTER));
            for (TextView c : chips) {
                c.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, h * 0.095f);
                c.setPadding(Math.round(h * 0.05f), 0, Math.round(h * 0.05f), 0);
                LinearLayout.LayoutParams cl = (LinearLayout.LayoutParams) c.getLayoutParams();
                cl.leftMargin = Math.round(h * 0.04f);
                c.setLayoutParams(cl);
            }
            FrameLayout.LayoutParams tl = new FrameLayout.LayoutParams(-1, -1);
            tl.leftMargin = Math.round(h * 0.14f) + side + Math.round(h * 0.1f);
            tl.rightMargin = Math.round(h * 0.06f);
            texts.setLayoutParams(tl);
            title.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, h * 0.13f);
            name.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, h * 0.25f);
            sub.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, h * 0.12f);
        });
        String uid = t.optString("uid", "");
        if (!uid.isEmpty()) {
            // the person's own frame and VIP, like on their profile
            Runnable look = () -> {
                JSONObject lk = lookOf(uid);
                String img = frameImage(lk);
                if (!img.isEmpty()) {
                    photo.setCrown(false);
                    showFrame(frame, img);
                }
                String vip = vipName(lk);
                if (!vip.isEmpty() && subRow.findViewWithTag("vip") == null) {
                    TextView v = topChip(a, subRow, vip);
                    v.setTag("vip");
                    subRow.removeView(v);
                    subRow.addView(v, 1);
                    float h = slide.getHeight();
                    if (h > 0) {
                        v.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, h * 0.095f);
                        v.setPadding(Math.round(h * 0.05f), 0, Math.round(h * 0.05f), 0);
                        ((LinearLayout.LayoutParams) v.getLayoutParams()).leftMargin = Math.round(h * 0.04f);
                    }
                    chips.add(v);
                }
            };
            if (lookOf(uid) != null) {
                look.run();
            }
            java.util.ArrayList<String> one = new java.util.ArrayList<>();
            one.add(uid);
            fetchLooks(a, one, look);
            try {
                com.google.firebase.database.FirebaseDatabase.getInstance().getReference("user_photos").child(uid)
                        .addListenerForSingleValueEvent(new com.google.firebase.database.ValueEventListener() {
                            @Override
                            public void onDataChange(com.google.firebase.database.DataSnapshot snap) {
                                Object v = snap.getValue();
                                if (!(v instanceof String)) {
                                    return;
                                }
                                try {
                                    byte[] bytes = android.util.Base64.decode((String) v, android.util.Base64.DEFAULT);
                                    Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                                    if (bmp != null) {
                                        photo.setPhoto(bmp);
                                    }
                                } catch (RuntimeException | OutOfMemoryError ignored) {
                                }
                            }

                            @Override
                            public void onCancelled(com.google.firebase.database.DatabaseError error) {
                            }
                        });
            } catch (RuntimeException | LinkageError error) {
                Log.e("ATCLIVE", "Top photo failed", error);
            }
        }
        return slide;
    }

    private static TextView topChip(Activity a, LinearLayout row, String name) {
        TextView c = new TextView(a);
        c.setText(name);
        c.setTextColor(0xFFFFFFFF);
        c.setTypeface(null, Typeface.BOLD);
        c.setSingleLine(true);
        c.setBackground(bg(a, badgeColor(name), 8));
        row.addView(c, new LinearLayout.LayoutParams(-2, -2));
        return c;
    }

    // round photo (or first letter) with a gold ring and a crown on top
    static final class TopPhoto extends View {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final String letter;
        private Bitmap photo;
        private boolean crown = true;

        TopPhoto(Context c, String name) {
            super(c);
            letter = name == null || name.isEmpty() ? "A" : name.substring(0, 1).toUpperCase(Locale.US);
        }

        void setPhoto(Bitmap b) {
            photo = b;
            invalidate();
        }

        // no crown when the person's own frame is shown
        void setCrown(boolean on) {
            crown = on;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth();
            float h = getHeight();
            float r = Math.min(w, h) * 0.38f;
            float cx = w / 2;
            float cy = h * 0.56f;
            p.setStyle(Paint.Style.FILL);
            p.setShader(null);
            p.setColor(0xFFFFCD3C);
            c.drawCircle(cx, cy, r * 1.1f, p);
            if (photo != null) {
                android.graphics.BitmapShader sh = new android.graphics.BitmapShader(photo,
                        android.graphics.Shader.TileMode.CLAMP, android.graphics.Shader.TileMode.CLAMP);
                android.graphics.Matrix m = new android.graphics.Matrix();
                float scale = 2 * r / Math.min(photo.getWidth(), photo.getHeight());
                m.setScale(scale, scale);
                m.postTranslate(cx - photo.getWidth() * scale / 2, cy - photo.getHeight() * scale / 2);
                sh.setLocalMatrix(m);
                p.setShader(sh);
                c.drawCircle(cx, cy, r, p);
                p.setShader(null);
            } else {
                p.setColor(0x55FFFFFF);
                c.drawCircle(cx, cy, r, p);
                p.setColor(0xFFFFFFFF);
                p.setTextAlign(Paint.Align.CENTER);
                p.setTextSize(r * 1.1f);
                p.setTypeface(Typeface.DEFAULT_BOLD);
                c.drawText(letter, cx, cy + r * 0.38f, p);
            }
            if (!crown) {
                return;
            }
            float cw = r * 0.95f;
            float top = cy - r * 1.1f - r * 0.12f;
            android.graphics.Path crown = new android.graphics.Path();
            crown.moveTo(cx - cw / 2, top + r * 0.25f);
            crown.lineTo(cx - cw / 2, top - r * 0.12f);
            crown.lineTo(cx - cw / 4, top + r * 0.08f);
            crown.lineTo(cx, top - r * 0.3f);
            crown.lineTo(cx + cw / 4, top + r * 0.08f);
            crown.lineTo(cx + cw / 2, top - r * 0.12f);
            crown.lineTo(cx + cw / 2, top + r * 0.25f);
            crown.close();
            p.setColor(0xFFFFCD3C);
            c.drawPath(crown, p);
        }
    }

    // banner link: "shop", "rewards" (handled by the screen) or a web link
    static boolean openWebLink(Activity a, String link) {
        if (link == null || !link.startsWith("https://")) {
            return false;
        }
        try {
            a.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                    android.net.Uri.parse(link)));
        } catch (RuntimeException error) {
            toast(a, "Could not open the link");
        }
        return true;
    }

    // ---------- user level (coins sent in gifts) ----------

    static int myLevel = 1;
    static int videoCallLevel = 5;

    static void readLevel(JSONObject reg) {
        if (reg == null) {
            return;
        }
        myLevel = Math.max(1, reg.optInt("level", myLevel));
        videoCallLevel = Math.max(1, reg.optInt("videoCallLevel", videoCallLevel));
    }

    // ---------- app update notice ----------

    private static final String VERSION_URL = "https://atclive-token-server.vercel.app/api/appversion";
    private static boolean updateAsked;

    private static long installedVersion(Activity a) {
        try {
            android.content.pm.PackageInfo info = a.getPackageManager().getPackageInfo(a.getPackageName(), 0);
            if (android.os.Build.VERSION.SDK_INT >= 28) {
                return info.getLongVersionCode();
            }
            return info.versionCode;
        } catch (Exception error) {
            return Long.MAX_VALUE;
        }
    }

    // shows "Update available" when the dashboard has a newer version than this app
    static void checkUpdate(Activity a) {
        new Thread(() -> {
            HttpURLConnection conn = null;
            JSONObject json = null;
            try {
                conn = (HttpURLConnection) new URL(VERSION_URL).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(15000);
                if (conn.getResponseCode() == 200) {
                    BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), "UTF-8"));
                    StringBuilder sb = new StringBuilder();
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line);
                    }
                    reader.close();
                    json = new JSONObject(sb.toString());
                }
            } catch (Exception error) {
                Log.e("ATCLIVE", "Update check failed", error);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
            final JSONObject info = json;
            a.runOnUiThread(() -> showUpdate(a, info));
        }).start();
    }

    private static void showUpdate(Activity a, JSONObject info) {
        if (info == null || gone(a)) {
            return;
        }
        long latest = info.optLong("versionCode", 0);
        String url = info.optString("url", "");
        boolean force = info.optBoolean("force", false);
        if (latest <= installedVersion(a) || !url.startsWith("https://")) {
            return;
        }
        if (updateAsked && !force) {
            return;
        }
        updateAsked = true;
        String name = info.optString("versionName", "");
        String notes = info.optString("notes", "");
        String msg = (name.isEmpty() ? "" : "Version " + name) + (notes.isEmpty() ? "" : (name.isEmpty() ? "" : "\n\n") + notes);
        AlertDialog.Builder b = new AlertDialog.Builder(a)
                .setTitle("Update available")
                .setMessage(msg.isEmpty() ? "A new version of ATCLIVE is ready." : msg)
                .setCancelable(!force)
                .setPositiveButton("Update", (d, w) -> {
                    openWebLink(a, url);
                    if (force) {
                        a.finishAffinity();
                    }
                });
        if (!force) {
            b.setNegativeButton("Later", null);
        }
        b.show();
    }

    // ---------- report and block ----------

    static final String PRIVACY_URL = "https://atclive-token-server.vercel.app/api/legal?p=privacy";
    static final String TERMS_URL = "https://atclive-token-server.vercel.app/api/legal?p=terms";
    private static final java.util.Set<String> BLOCKED = new java.util.HashSet<>();
    private static final String[] REPORT_KEYS = {"nudity", "abuse", "spam", "fake", "minor", "other"};
    private static final String[] REPORT_LABELS = {"Nudity or sexual content", "Abuse or bullying",
            "Spam or scam", "Fake account", "Under 18", "Other"};

    static String myUid() {
        try {
            FirebaseUser u = FirebaseAuth.getInstance().getCurrentUser();
            return u == null ? "" : u.getUid();
        } catch (RuntimeException | LinkageError error) {
            return "";
        }
    }

    static boolean isBlocked(String uid) {
        return uid != null && BLOCKED.contains(uid);
    }

    // load who I blocked (their chat is hidden from me)
    static void loadBlocked(Activity a) {
        startGiftBanner(a);
        action(a, "blocked_list", (code, json) -> {
            if (code != 200 || json == null) {
                return;
            }
            JSONArray list = json.optJSONArray("list");
            BLOCKED.clear();
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject o = list.optJSONObject(i);
                if (o != null) {
                    BLOCKED.add(o.optString("uid"));
                }
            }
        });
    }

    // viewer: the host may have blocked me from their live or room
    static void checkBlockedBy(Activity a, String hostId, Runnable onBlocked) {
        if (hostId == null || hostId.isEmpty() || hostId.equals(myUid())) {
            return;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("action", "block_check");
            body.put("hostId", hostId);
            call(a, body, (code, json) -> {
                if (code == 200 && json != null && json.optBoolean("blocked")) {
                    toast(a, "You can't join this room");
                    onBlocked.run();
                }
            });
        } catch (Exception error) {
            Log.e("ATCLIVE", "Block check failed", error);
        }
    }

    // tap on a person: their profile card (Report and Block are in its "!" menu)
    static void userActions(Activity a, String uid, String name, String where) {
        if (uid == null || uid.isEmpty() || gone(a)) {
            return;
        }
        UserCard.show(a, uid, name, where);
    }

    // Report or Block
    static void reportOrBlock(Activity a, String uid, String name, String where) {
        if (uid == null || uid.isEmpty() || uid.equals(myUid()) || gone(a)) {
            return;
        }
        String who = name == null || name.trim().isEmpty() ? "User" : name.trim();
        boolean blocked = isBlocked(uid);
        new AlertDialog.Builder(a)
                .setTitle(who)
                .setItems(new String[]{"Report", blocked ? "Unblock" : "Block"}, (d, which) -> {
                    if (which == 0) {
                        askReport(a, uid, who, where);
                    } else if (blocked) {
                        setBlocked(a, uid, false, null);
                    } else {
                        new AlertDialog.Builder(a)
                                .setTitle("Block " + who + "?")
                                .setMessage("They can't join your lives or rooms, and you won't see their chat.")
                                .setPositiveButton("Block", (d2, w2) -> setBlocked(a, uid, true, null))
                                .setNegativeButton("Cancel", null)
                                .show();
                    }
                })
                .show();
    }

    private static void askReport(Activity a, String uid, String name, String where) {
        new AlertDialog.Builder(a)
                .setTitle("Report " + name)
                .setItems(REPORT_LABELS, (d, which) -> {
                    try {
                        JSONObject body = new JSONObject();
                        body.put("action", "report");
                        body.put("targetUid", uid);
                        body.put("reason", REPORT_KEYS[which]);
                        body.put("where", where == null ? "app" : where);
                        call(a, body, (code, json) -> toast(a, code == 200
                                ? "Thanks. We will check it."
                                : code == 429 ? "Too many reports today" : "Could not send the report"));
                    } catch (Exception error) {
                        toast(a, "Could not send the report");
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private static void setBlocked(Activity a, String uid, boolean block, Runnable after) {
        try {
            JSONObject body = new JSONObject();
            body.put("action", block ? "block" : "unblock");
            body.put("targetUid", uid);
            call(a, body, (code, json) -> {
                if (code == 200) {
                    if (block) {
                        BLOCKED.add(uid);
                    } else {
                        BLOCKED.remove(uid);
                    }
                    toast(a, block ? "Blocked" : "Unblocked");
                    if (after != null) {
                        after.run();
                    }
                } else {
                    toast(a, "Could not change it. Try again.");
                }
            });
        } catch (Exception error) {
            toast(a, "Could not change it. Try again.");
        }
    }

    // Settings: list of blocked users, tap one to unblock
    static void showBlockedUsers(Activity a) {
        action(a, "blocked_list", (code, json) -> {
            if (code != 200 || json == null) {
                toast(a, "Could not load the list");
                return;
            }
            JSONArray list = json.optJSONArray("list");
            int n = list == null ? 0 : list.length();
            if (n == 0) {
                new AlertDialog.Builder(a).setTitle("Blocked users")
                        .setMessage("You haven't blocked anyone.")
                        .setPositiveButton("OK", null).show();
                return;
            }
            String[] labels = new String[n];
            String[] uids = new String[n];
            for (int i = 0; i < n; i++) {
                JSONObject o = list.optJSONObject(i);
                uids[i] = o == null ? "" : o.optString("uid");
                labels[i] = (o == null ? "User" : o.optString("name", "User"))
                        + "  ·  ID " + (o == null ? "" : o.optString("shortId")) + "   (tap to unblock)";
            }
            new AlertDialog.Builder(a).setTitle("Blocked users")
                    .setItems(labels, (d, which) -> setBlocked(a, uids[which], false, () -> showBlockedUsers(a)))
                    .setNegativeButton("Close", null).show();
        });
    }

    // Settings / login: Privacy Policy and Terms of Use
    static void showLegal(Activity a) {
        new AlertDialog.Builder(a).setTitle("ATCLIVE")
                .setItems(new String[]{"Privacy Policy", "Terms of Use"},
                        (d, which) -> openWebLink(a, which == 0 ? PRIVACY_URL : TERMS_URL))
                .show();
    }

    // chat line where the name can be tapped to Report or Block
    static CharSequence chatLine(Activity a, String badges, String name, String rest, String uid, String where) {
        CharSequence base = badgeLine(a, badges, name, rest);
        if (uid == null || uid.isEmpty() || uid.equals(myUid())) {
            return base;
        }
        SpannableStringBuilder sb = new SpannableStringBuilder(base);
        String shown = name == null ? "Guest" : name;
        int end = sb.length() - (rest == null ? 0 : rest.length());
        int start = Math.max(0, end - shown.length());
        sb.setSpan(new android.text.style.ClickableSpan() {
            @Override
            public void onClick(View widget) {
                userActions(a, uid, shown, where);
            }

            @Override
            public void updateDrawState(android.text.TextPaint ds) {
                ds.setUnderlineText(false);
            }
        }, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return sb;
    }

    // ---------- blocked account / device ----------

    static void showBanned(Activity a, JSONObject reg) {
        LinearLayout page = new LinearLayout(a);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setGravity(Gravity.CENTER);
        page.setBackgroundColor(DARK);
        page.setPadding(dp(a, 30), dp(a, 30), dp(a, 30), dp(a, 30));

        page.addView(text(a, "⛔", 60, WHITE));
        TextView title = text(a, "Account blocked", 24, WHITE);
        title.setTypeface(null, Typeface.BOLD);
        title.setPadding(0, dp(a, 16), 0, dp(a, 8));
        page.addView(title);

        boolean device = reg != null && reg.optBoolean("deviceBanned", false);
        page.addView(text(a, device ? "This device is blocked from ATCLIVE."
                : "Your account is blocked from ATCLIVE.", 15, MUTED));
        String id = reg == null ? "" : reg.optString("shortId", "");
        if (!id.isEmpty()) {
            TextView idView = text(a, "ID " + id, 14, MUTED);
            idView.setPadding(0, dp(a, 6), 0, 0);
            page.addView(idView);
        }
        TextView help = text(a, "Contact support if you think this is a mistake.", 13, MUTED);
        help.setPadding(0, dp(a, 20), 0, dp(a, 26));
        page.addView(help);

        TextView close = button(a, "Close app", PINK);
        close.setOnClickListener(v -> a.finishAffinity());
        page.addView(close, new LinearLayout.LayoutParams(-1, -2));
        a.setContentView(page);
    }

    // ---------- daily check-in ----------

    static void maybeCheckIn(Activity a, JSONObject reg, CoinsChanged changed) {
        if (reg == null || !reg.optBoolean("dailyOn", false)
                || reg.optBoolean("dailyClaimed", false) || reg.optInt("dailyAmount", 0) <= 0) {
            return;
        }
        int amount = reg.optInt("dailyAmount", 0);

        LinearLayout box = new LinearLayout(a);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(dp(a, 22), dp(a, 22), dp(a, 22), dp(a, 18));
        box.setBackground(bg(a, PURPLE, 22));
        box.addView(text(a, "🎁", 48, WHITE));
        TextView title = text(a, "Daily check-in", 21, WHITE);
        title.setTypeface(null, Typeface.BOLD);
        title.setPadding(0, dp(a, 8), 0, dp(a, 4));
        box.addView(title);
        box.addView(text(a, "Claim your free coins for today", 14, MUTED));
        TextView coins = text(a, "+" + amount + " coins", 26, 0xFFFFD166);
        coins.setTypeface(null, Typeface.BOLD);
        coins.setPadding(0, dp(a, 12), 0, dp(a, 18));
        box.addView(coins);
        TextView claim = button(a, "Claim", PINK);
        box.addView(claim, new LinearLayout.LayoutParams(-1, -2));
        TextView later = text(a, "Later", 14, MUTED);
        later.setPadding(0, dp(a, 14), 0, 0);
        box.addView(later);

        AlertDialog dialog = new AlertDialog.Builder(a).setView(box).create();
        if (dialog.getWindow() != null) {
            dialog.getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        }
        claim.setOnClickListener(v -> {
            claim.setEnabled(false);
            claim.setText("Claiming...");
            claimDaily(a, changed, dialog::dismiss);
        });
        later.setOnClickListener(v -> dialog.dismiss());
        dialog.show();
    }

    private static void claimDaily(Activity a, CoinsChanged changed, Runnable after) {
        action(a, "daily_checkin", (code, json) -> {
            if (after != null) {
                after.run();
            }
            if (code == 200 && json != null) {
                toast(a, "+" + json.optInt("amount") + " coins added");
                if (changed != null) {
                    changed.coins(json.optInt("coins"));
                }
            } else if (code == 409) {
                toast(a, "Already claimed today");
            } else if (code == 400) {
                toast(a, "Daily check-in is off right now");
            } else {
                toast(a, "Could not claim. Try again.");
            }
        });
    }

    // ---------- rewards (profile menu) ----------

    static void showRewards(Activity a, CoinsChanged changed) {
        action(a, "reward_status", (code, json) -> {
            if (code != 200 || json == null) {
                toast(a, "Could not load rewards");
                return;
            }
            if (json.optBoolean("rewardBlocked", false)) {
                new AlertDialog.Builder(a).setTitle("Rewards")
                        .setMessage("Rewards are not available for this account.")
                        .setPositiveButton("OK", null).show();
                return;
            }
            StringBuilder sb = new StringBuilder();
            boolean canClaim = json.optBoolean("dailyOn") && !json.optBoolean("dailyClaimed")
                    && json.optInt("dailyAmount") > 0;
            if (json.optBoolean("dailyOn")) {
                sb.append("🎁 Daily check-in: +").append(json.optInt("dailyAmount")).append(" coins\n")
                        .append(json.optBoolean("dailyClaimed") ? "Claimed today ✓" : "Ready to claim")
                        .append("\n\n");
            } else {
                sb.append("🎁 Daily check-in is off right now\n\n");
            }
            if (json.optBoolean("liveRewardOn")) {
                sb.append("🎤 Host live reward: +").append(json.optInt("liveRewardAmount"))
                        .append(" coins after ").append(json.optInt("liveRewardMinutes"))
                        .append(" minutes live in a day\n")
                        .append(json.optBoolean("liveRewardClaimed") ? "Claimed today ✓" : "Not claimed yet");
            } else {
                sb.append("🎤 Host live reward is off right now");
            }
            AlertDialog.Builder b = new AlertDialog.Builder(a).setTitle("Rewards")
                    .setMessage(sb.toString()).setNegativeButton("Close", null);
            if (canClaim) {
                b.setPositiveButton("Claim check-in", (d, w) -> claimDaily(a, changed, null));
            }
            b.show();
        });
    }

    // ---------- this month's numbers for a host ----------

    static void myMonthLine(Activity a, TextView view) {
        action(a, "my_month", (code, json) -> {
            if (code != 200 || json == null) {
                return;
            }
            long minutes = json.optLong("minutes", 0);
            view.setText(String.format(Locale.US, "This month:  💎 %d  ·  %d days  ·  %dh %02dm live",
                    json.optLong("gifts", 0), json.optInt("days", 0), minutes / 60, minutes % 60));
            view.setVisibility(View.VISIBLE);
        });
    }

    // ---------- Live Record (host): each day of the month ----------

    static TextView liveRecordButton(Context c) {
        TextView b = text(c, "✅ Live Record ›", 12, WHITE);
        b.setTypeface(null, Typeface.BOLD);
        b.setPadding(dp(c, 14), dp(c, 5), dp(c, 14), dp(c, 5));
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                new int[] {0xFF7B2FF7, 0xFFFF1681});
        g.setCornerRadius(dp(c, 22));
        b.setBackground(g);
        return b;
    }

    private static String hm(long minutes) {
        return String.format(Locale.US, "%dh %02dm", minutes / 60, minutes % 60);
    }

    private static String niceDay(String key) {
        String[] names = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
        try {
            int mo = Integer.parseInt(key.substring(5, 7));
            return Integer.parseInt(key.substring(8, 10)) + " " + names[mo - 1];
        } catch (RuntimeException e) {
            return key;
        }
    }

    static void showLiveRecord(Activity a, Runnable back) {
        ScrollView scroll = new ScrollView(a);
        scroll.setBackgroundColor(DARK);
        LinearLayout page = new LinearLayout(a);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(a, 14), dp(a, 24), dp(a, 14), dp(a, 24));
        scroll.addView(page);
        a.setContentView(scroll);

        TextView title = text(a, "‹  Live Record", 22, WHITE);
        title.setTypeface(null, Typeface.BOLD);
        title.setGravity(Gravity.START);
        title.setOnClickListener(v -> back.run());
        page.addView(title);
        TextView loading = text(a, "Loading...", 15, MUTED);
        loading.setPadding(0, dp(a, 40), 0, 0);
        page.addView(loading);

        action(a, "my_record", (code, json) -> {
            page.removeView(loading);
            if (code != 200 || json == null) {
                TextView t = text(a, "Could not load. Tap to try again.", 14, MUTED);
                t.setPadding(0, dp(a, 40), 0, 0);
                t.setOnClickListener(v -> showLiveRecord(a, back));
                page.addView(t);
                return;
            }
            int need = json.optInt("need", 60);
            JSONArray rows = json.optJSONArray("rows");
            JSONObject today = rows != null && rows.length() > 0 ? rows.optJSONObject(0) : null;

            // today, big
            LinearLayout box = new LinearLayout(a);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setPadding(dp(a, 16), dp(a, 14), dp(a, 16), dp(a, 14));
            box.setBackground(outline(a, PURPLE, BORDER, 18));
            TextView th = text(a, "Today · " + niceDay(json.optString("today")), 14, MUTED);
            th.setGravity(Gravity.START);
            box.addView(th);
            long tMin = today == null ? 0 : today.optLong("minutes");
            boolean tOk = today != null && today.optBoolean("ok");
            TextView tv = text(a, (tOk ? "✅ " : "❌ ") + hm(tMin) + "   ·   💎 "
                    + (today == null ? 0 : today.optLong("coins")), 22, WHITE);
            tv.setTypeface(null, Typeface.BOLD);
            tv.setGravity(Gravity.START);
            tv.setPadding(0, dp(a, 6), 0, dp(a, 4));
            box.addView(tv);
            long left = Math.max(0, need - tMin);
            TextView rule = text(a, tOk ? "Today counts" : "Need " + hm(left) + " more live today to count",
                    13, tOk ? 0xFF7CFFB2 : 0xFFFFD166);
            rule.setGravity(Gravity.START);
            box.addView(rule);
            page.addView(box, margin(a, 16));

            // this month
            LinearLayout sum = new LinearLayout(a);
            sum.addView(stat(a, String.valueOf(json.optInt("okDays")), "Days ✅"));
            sum.addView(stat(a, hm(json.optLong("totalMinutes")), "Hours"));
            sum.addView(stat(a, String.valueOf(json.optLong("monthCoins")), "Coins"));
            page.addView(sum, margin(a, 10));

            TextView note = text(a, "A day gets ✅ with at least " + hm(need) + " live (video + audio).", 12, MUTED);
            note.setGravity(Gravity.START);
            note.setPadding(dp(a, 4), 0, 0, 0);
            page.addView(note, margin(a, 12));

            // header
            page.addView(recordRow(a, "Date", "Day", "Hours", "Today coins", true), margin(a, 14));
            for (int i = 0; rows != null && i < rows.length(); i++) {
                JSONObject r = rows.optJSONObject(i);
                if (r == null) {
                    continue;
                }
                long min = r.optLong("minutes");
                long coins = r.optLong("coins");
                page.addView(recordRow(a, niceDay(r.optString("day")), r.optBoolean("ok") ? "✅" : "❌",
                        min > 0 ? hm(min) : "-", coins > 0 ? "💎 " + coins : "-", false), margin(a, 4));
            }
        });
    }

    private static LinearLayout.LayoutParams margin(Context c, int topDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(c, topDp);
        return lp;
    }

    private static LinearLayout stat(Context c, String value, String label) {
        LinearLayout box = new LinearLayout(c);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(c, 6), dp(c, 12), dp(c, 6), dp(c, 12));
        box.setBackground(bg(c, PURPLE, 14));
        TextView v = text(c, value, 17, WHITE);
        v.setTypeface(null, Typeface.BOLD);
        box.addView(v);
        box.addView(text(c, label, 12, MUTED));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1);
        lp.setMargins(dp(c, 3), 0, dp(c, 3), 0);
        box.setLayoutParams(lp);
        return box;
    }

    private static LinearLayout recordRow(Context c, String date, String day, String hours, String coins, boolean head) {
        LinearLayout row = new LinearLayout(c);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(c, 12), dp(c, 10), dp(c, 12), dp(c, 10));
        row.setBackground(bg(c, head ? 0x00000000 : BOX, 12));
        int color = head ? MUTED : WHITE;
        int size = head ? 12 : 14;
        String[] cells = {date, day, hours, coins};
        float[] weights = {1.2f, 0.7f, 1.1f, 1.3f};
        for (int i = 0; i < 4; i++) {
            TextView t = text(c, cells[i], size, color);
            t.setGravity(i == 0 ? Gravity.START : Gravity.CENTER);
            row.addView(t, new LinearLayout.LayoutParams(0, -2, weights[i]));
        }
        return row;
    }

    // ---------- agency: approve a host by typing their ID ----------

    static LinearLayout approveById(Activity a, JSONArray requests, Pick onPick) {
        LinearLayout row = new LinearLayout(a);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, 0, 0, dp(a, 10));
        final EditText input = new EditText(a);
        input.setHint("Approve by user ID");
        input.setHintTextColor(0xFF8C86A8);
        input.setTextColor(WHITE);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_NUMBER);
        input.setPadding(dp(a, 14), dp(a, 10), dp(a, 14), dp(a, 10));
        input.setBackground(outline(a, 0xFF1E1645, 0xFF3A3170, 14));
        row.addView(input, new LinearLayout.LayoutParams(0, -2, 1));
        TextView ok = button(a, "Approve", 0xFF168A40);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.leftMargin = dp(a, 8);
        row.addView(ok, lp);
        ok.setOnClickListener(v -> {
            String id = input.getText().toString().trim();
            if (id.isEmpty()) {
                input.setError("Enter the user ID");
                return;
            }
            for (int i = 0; requests != null && i < requests.length(); i++) {
                JSONObject r = requests.optJSONObject(i);
                if (r != null && id.equals(r.optString("shortId"))) {
                    onPick.pick(r.optString("uid"), r.optString("name", "Host"));
                    return;
                }
            }
            input.setError("No host request from this ID");
        });
        return row;
    }

    // ---------- shop: frames, entry effects, VIP ----------

    static void openShop(Activity a, Runnable back, CoinsChanged changed) {
        new Shop(a, back, changed).show();
    }

    private static final class Shop {
        private final Activity a;
        private final Runnable back;
        private final CoinsChanged changed;
        private String tab = "frame";
        private JSONObject data;
        private LinearLayout grid;
        private TextView coinsView;
        private final LinearLayout[] tabViews = new LinearLayout[1];

        Shop(Activity a, Runnable back, CoinsChanged changed) {
            this.a = a;
            this.back = back;
            this.changed = changed;
        }

        void show() {
            ScrollView scroll = new ScrollView(a);
            scroll.setBackgroundColor(DARK);
            scroll.setVerticalScrollBarEnabled(false);
            LinearLayout page = new LinearLayout(a);
            page.setOrientation(LinearLayout.VERTICAL);
            page.setPadding(dp(a, 14), dp(a, 24), dp(a, 14), dp(a, 24));
            scroll.addView(page);
            a.setContentView(scroll);

            LinearLayout bar = new LinearLayout(a);
            bar.setGravity(Gravity.CENTER_VERTICAL);
            TextView title = text(a, "‹  Shop", 22, WHITE);
            title.setTypeface(null, Typeface.BOLD);
            title.setGravity(Gravity.START);
            title.setOnClickListener(v -> back.run());
            bar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
            coinsView = text(a, "🪙 ...", 14, 0xFFFFD166);
            coinsView.setTypeface(null, Typeface.BOLD);
            coinsView.setPadding(dp(a, 12), dp(a, 8), dp(a, 12), dp(a, 8));
            coinsView.setBackground(bg(a, 0x22FFFFFF, 20));
            bar.addView(coinsView);
            page.addView(bar);

            LinearLayout tabs = new LinearLayout(a);
            tabs.setPadding(0, dp(a, 18), 0, dp(a, 14));
            tabViews[0] = tabs;
            page.addView(tabs);

            grid = new LinearLayout(a);
            grid.setOrientation(LinearLayout.VERTICAL);
            page.addView(grid);
            drawTabs();
            TextView loading = text(a, "Loading...", 15, MUTED);
            loading.setPadding(0, dp(a, 40), 0, 0);
            grid.addView(loading);
            load();
        }

        private void drawTabs() {
            LinearLayout tabs = tabViews[0];
            tabs.removeAllViews();
            String[][] list = {{"frame", "Frames"}, {"entry", "Entry"}, {"vip", "VIP"}};
            for (String[] t : list) {
                boolean on = t[0].equals(tab);
                TextView v = text(a, t[1], 14, on ? WHITE : MUTED);
                v.setTypeface(null, Typeface.BOLD);
                v.setPadding(dp(a, 18), dp(a, 8), dp(a, 18), dp(a, 8));
                v.setBackground(on ? bg(a, PINK, 20) : outline(a, 0x00000000, 0xFF3A3170, 20));
                v.setOnClickListener(x -> {
                    tab = t[0];
                    drawTabs();
                    drawItems();
                });
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
                lp.rightMargin = dp(a, 8);
                tabs.addView(v, lp);
            }
        }

        private void load() {
            action(a, "store_list", (code, json) -> {
                if (code == 200 && json != null) {
                    use(json);
                } else {
                    grid.removeAllViews();
                    TextView t = text(a, "Could not load the shop. Tap to try again.", 14, MUTED);
                    t.setPadding(0, dp(a, 40), 0, 0);
                    t.setOnClickListener(v -> load());
                    grid.addView(t);
                }
            });
        }

        private void use(JSONObject json) {
            data = json;
            if (json.has("coins")) {
                coinsView.setText("🪙 " + json.optInt("coins"));
                if (changed != null) {
                    changed.coins(json.optInt("coins"));
                }
            }
            drawItems();
        }

        private void drawItems() {
            if (data == null) {
                return;
            }
            grid.removeAllViews();
            JSONArray items = data.optJSONArray("items");
            java.util.ArrayList<JSONObject> list = new java.util.ArrayList<>();
            for (int i = 0; items != null && i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it != null && tab.equals(it.optString("type"))) {
                    list.add(it);
                }
            }
            if (list.isEmpty()) {
                TextView t = text(a, "Nothing here yet", 15, MUTED);
                t.setPadding(0, dp(a, 40), 0, dp(a, 40));
                t.setBackground(bg(a, BOX, 18));
                grid.addView(t);
                return;
            }
            for (int i = 0; i < list.size(); i += 2) {
                LinearLayout row = new LinearLayout(a);
                row.addView(card(list.get(i)));
                if (i + 1 < list.size()) {
                    row.addView(card(list.get(i + 1)));
                } else {
                    row.addView(new View(a), new LinearLayout.LayoutParams(0, 1, 1));
                }
                grid.addView(row);
            }
        }

        private LinearLayout card(JSONObject it) {
            LinearLayout box = new LinearLayout(a);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setGravity(Gravity.CENTER_HORIZONTAL);
            box.setPadding(dp(a, 10), dp(a, 14), dp(a, 10), dp(a, 12));
            box.setBackground(outline(a, BOX, BORDER, 18));

            String type = it.optString("type");
            FrameLayout pic = new FrameLayout(a);
            TextView icon = text(a, "vip".equals(type) ? "👑" : "entry".equals(type) ? "🚗" : "💍", 34, WHITE);
            GradientDrawable circle = new GradientDrawable();
            circle.setShape(GradientDrawable.OVAL);
            circle.setColor(0xFF2A1745);
            icon.setBackground(circle);
            pic.addView(icon, new FrameLayout.LayoutParams(-1, -1));
            String image = it.optString("image", "");
            if (!image.isEmpty()) {
                icon.setText("");
                ImageView iv = pictureView(a);
                pic.addView(iv, new FrameLayout.LayoutParams(-1, -1));
                loadImage(image, iv);
            }
            box.addView(pic, new LinearLayout.LayoutParams(dp(a, 72), dp(a, 72)));

            TextView name = text(a, it.optString("name"), 14, WHITE);
            name.setTypeface(null, Typeface.BOLD);
            name.setSingleLine(true);
            name.setEllipsize(TextUtils.TruncateAt.END);
            name.setPadding(0, dp(a, 8), 0, 0);
            box.addView(name, new LinearLayout.LayoutParams(-1, -2));

            long until = it.optLong("ownedUntil", 0);
            boolean owned = until > System.currentTimeMillis();
            String sub = owned
                    ? Math.max(1, (until - System.currentTimeMillis()) / 86400000L + 1) + " days left"
                    : it.optInt("days") + " days";
            box.addView(text(a, sub, 12, MUTED));

            TextView act;
            if (owned && it.optBoolean("equipped")) {
                act = button(a, "In use ✓", 0xFF168A40);
                act.setOnClickListener(v -> equip(type, ""));
            } else if (owned && !"vip".equals(type)) {
                act = button(a, "Use", 0xFF7B2FF7);
                act.setOnClickListener(v -> equip(type, it.optString("id")));
            } else if (owned) {
                act = button(a, "Active ✓", 0xFF168A40);
                act.setOnClickListener(v -> askBuy(it));
            } else {
                act = button(a, "🪙 " + it.optInt("price"), PINK);
                act.setOnClickListener(v -> askBuy(it));
            }
            act.setTextSize(13);
            act.setSingleLine(true);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(-1, -2);
            alp.topMargin = dp(a, 10);
            box.addView(act, alp);

            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1);
            lp.setMargins(dp(a, 4), dp(a, 4), dp(a, 4), dp(a, 4));
            box.setLayoutParams(lp);
            return box;
        }

        private void askBuy(JSONObject it) {
            boolean owned = it.optLong("ownedUntil", 0) > System.currentTimeMillis();
            new AlertDialog.Builder(a)
                    .setTitle(owned ? "Add more days?" : "Buy " + it.optString("name") + "?")
                    .setMessage(it.optInt("price") + " coins for " + it.optInt("days") + " days")
                    .setPositiveButton("Buy", (d, w) -> buy(it.optString("id")))
                    .setNegativeButton("Cancel", null)
                    .show();
        }

        private void buy(String id) {
            try {
                JSONObject body = new JSONObject();
                body.put("action", "store_buy");
                body.put("itemId", id);
                call(a, body, (code, json) -> {
                    if (code == 200 && json != null) {
                        toast(a, "Bought ✓");
                        use(json);
                    } else if (code == 402) {
                        toast(a, "Not enough coins. Get coins from a reseller.");
                    } else {
                        toast(a, "Could not buy. Try again.");
                    }
                });
            } catch (Exception ignored) {
            }
        }

        private void equip(String type, String id) {
            try {
                JSONObject body = new JSONObject();
                body.put("action", "store_equip");
                body.put("type", type);
                body.put("itemId", id);
                call(a, body, (code, json) -> {
                    if (code == 200 && json != null) {
                        toast(a, id.isEmpty() ? "Taken off" : "Now in use ✓");
                        use(json);
                    } else {
                        toast(a, "Could not change. Try again.");
                    }
                });
            } catch (Exception ignored) {
            }
        }
    }

    // ---------- badges (VIP, Agency, Host, Admin...) ----------

    // register answer -> "VIP 1|Agency|Host"
    static String badgesOf(JSONObject reg) {
        JSONArray arr = reg == null ? null : reg.optJSONArray("badges");
        if (arr == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < arr.length() && i < 6; i++) {
            String b = arr.optString(i, "").replace("|", " ").trim();
            if (b.isEmpty()) {
                continue;
            }
            if (sb.length() > 0) {
                sb.append('|');
            }
            sb.append(b);
        }
        return sb.toString();
    }

    static int badgeColor(String badge) {
        String k = badge.toLowerCase(Locale.US).trim();
        if (k.startsWith("vip")) {
            String digits = k.replaceAll("[^0-9]", "");
            int level = 1;
            try {
                level = digits.isEmpty() ? 1 : Integer.parseInt(digits.substring(0, Math.min(2, digits.length())));
            } catch (NumberFormatException ignored) {
            }
            int[] colors = {0xFF2F80ED, 0xFF00A6A6, 0xFF22A447, 0xFFE67E22,
                    0xFF9B3DFF, 0xFFE91E63, 0xFFC62828, 0xFFD99A00};
            return colors[Math.max(1, Math.min(8, level)) - 1];
        }
        switch (k) {
            case "ceo":
                return 0xFFB8860B;
            case "super admin":
                return 0xFFC62828;
            case "admin":
                return 0xFFE53935;
            case "agency":
                return 0xFFFF6F00;
            case "reseller":
                return 0xFF00A86B;
            case "host":
                return 0xFFFF1681;
            case "gamer":
                return 0xFF00ACC1;
            default:
                return 0xFF7B2FF7;
        }
    }

    // small rounded colored label inside a line of text
    private static final class BadgeSpan extends ReplacementSpan {
        private final int color;
        private final float pad;
        private final float textSize;

        BadgeSpan(Context c, int color) {
            this.color = color;
            this.pad = 5 * c.getResources().getDisplayMetrics().density;
            this.textSize = 10 * c.getResources().getDisplayMetrics().scaledDensity;
        }

        @Override
        public int getSize(Paint paint, CharSequence text, int start, int end, Paint.FontMetricsInt fm) {
            float old = paint.getTextSize();
            paint.setTextSize(textSize);
            float w = paint.measureText(text, start, end);
            paint.setTextSize(old);
            return Math.round(w + pad * 2);
        }

        @Override
        public void draw(Canvas canvas, CharSequence text, int start, int end, float x, int top, int y,
                int bottom, Paint paint) {
            Paint.FontMetrics line = paint.getFontMetrics();
            float center = y + (line.ascent + line.descent) / 2f;
            float oldSize = paint.getTextSize();
            int oldColor = paint.getColor();
            boolean oldBold = paint.isFakeBoldText();
            paint.setTextSize(textSize);
            paint.setFakeBoldText(true);
            Paint.FontMetrics fm = paint.getFontMetrics();
            float w = paint.measureText(text, start, end);
            float h = (fm.descent - fm.ascent) + pad * 0.5f;
            RectF r = new RectF(x, center - h / 2f, x + w + pad * 2, center + h / 2f);
            paint.setColor(color);
            canvas.drawRoundRect(r, h / 2f, h / 2f, paint);
            paint.setColor(Color.WHITE);
            canvas.drawText(text, start, end, x + pad, center - (fm.ascent + fm.descent) / 2f, paint);
            paint.setTextSize(oldSize);
            paint.setColor(oldColor);
            paint.setFakeBoldText(oldBold);
        }
    }

    // chat line: [VIP 1] [Agency] Name + rest
    static CharSequence badgeLine(Context c, String badges, String name, String rest) {
        SpannableStringBuilder sb = new SpannableStringBuilder();
        if (badges != null) {
            for (String b : badges.split("\\|")) {
                b = b.trim();
                if (b.isEmpty()) {
                    continue;
                }
                int st = sb.length();
                sb.append(b);
                sb.setSpan(new BadgeSpan(c, badgeColor(b)), st, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                sb.append(' ');
            }
        }
        int ns = sb.length();
        sb.append(name == null ? "Guest" : name);
        sb.setSpan(new ForegroundColorSpan(0xFFFFD166), ns, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        sb.setSpan(new StyleSpan(Typeface.BOLD), ns, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        sb.append(rest == null ? "" : rest);
        return sb;
    }

    // profile: VIP picture chip + role badges, after the level
    static void addBadgeChips(Context c, LinearLayout row, JSONObject reg) {
        JSONObject vip = reg == null ? null : reg.optJSONObject("vip");
        String vipName = vip == null ? "" : vip.optString("name", "VIP");
        if (vip != null) {
            LinearLayout chip = new LinearLayout(c);
            chip.setGravity(Gravity.CENTER_VERTICAL);
            chip.setPadding(dp(c, 3), dp(c, 2), dp(c, 10), dp(c, 2));
            chip.setBackground(outline(c, 0xFF2A1A00, GOLD, 14));
            ImageView pic = pictureView(c);
            loadImage(vip.optString("image", ""), pic);
            chip.addView(pic, new LinearLayout.LayoutParams(dp(c, 24), dp(c, 24)));
            TextView t = text(c, vipName, 12, 0xFFFFD166);
            t.setTypeface(null, Typeface.BOLD);
            t.setPadding(dp(c, 4), 0, 0, 0);
            chip.addView(t);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(c, 28));
            lp.leftMargin = dp(c, 6);
            row.addView(chip, lp);
        }
        for (String b : badgesOf(reg).split("\\|")) {
            if (b.isEmpty() || b.equals(vipName)) {
                continue;
            }
            TextView t = text(c, b, 11, WHITE);
            t.setTypeface(null, Typeface.BOLD);
            t.setPadding(dp(c, 10), dp(c, 4), dp(c, 10), dp(c, 4));
            t.setBackground(bg(c, badgeColor(b), 14));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
            lp.leftMargin = dp(c, 6);
            row.addView(t, lp);
        }
    }

    // ---------- big entry effect (flies across the live screen) ----------

    private interface BitmapDone {
        void done(Bitmap bitmap);
    }

    private static final ArrayList<Runnable> ENTRY_QUEUE = new ArrayList<>();
    private static boolean entryPlaying;

    private static void fetchBitmap(String url, BitmapDone done) {
        Bitmap cached = IMAGES.get(url);
        if (cached != null) {
            done.done(cached);
            return;
        }
        new Thread(() -> {
            Bitmap bitmap = null;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(15000);
                if (conn.getResponseCode() == 200) {
                    InputStream in = conn.getInputStream();
                    bitmap = BitmapFactory.decodeStream(in);
                    in.close();
                }
            } catch (Exception | OutOfMemoryError error) {
                Log.e("ATCLIVE", "Entry image failed", error);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
            final Bitmap result = bitmap;
            MAIN.post(() -> {
                if (result != null) {
                    IMAGES.put(url, result);
                }
                done.done(result);
            });
        }).start();
    }

    // load the picture early so it is ready when someone enters
    static void preloadEntry(String url) {
        if (url != null && url.startsWith("https://") && !isSvga(url) && !IMAGES.containsKey(url)) {
            fetchBitmap(url, b -> {
            });
        }
    }

    static void playEntry(Activity a, String name, String entryName, String image) {
        if (gone(a) || image == null || !image.startsWith("https://")) {
            return;
        }
        if (isSvga(image)) {
            ENTRY_QUEUE.add(() -> fetchSvga(a, image, item -> {
                if (gone(a) || item == null) {
                    nextEntry();
                    return;
                }
                showSvgaEntry(a, name, entryName, item);
            }));
            if (!entryPlaying) {
                nextEntry();
            }
            return;
        }
        ENTRY_QUEUE.add(() -> fetchBitmap(image, bitmap -> {
            if (gone(a) || bitmap == null) {
                nextEntry();
                return;
            }
            showEntry(a, name, entryName, bitmap);
        }));
        if (!entryPlaying) {
            nextEntry();
        }
    }

    private static void nextEntry() {
        if (ENTRY_QUEUE.isEmpty()) {
            entryPlaying = false;
            return;
        }
        entryPlaying = true;
        ENTRY_QUEUE.remove(0).run();
    }

    private static void showEntry(Activity a, String name, String entryName, Bitmap bitmap) {
        View content = a.findViewById(android.R.id.content);
        if (!(content instanceof FrameLayout)) {
            nextEntry();
            return;
        }
        final FrameLayout root = (FrameLayout) content;
        int screenW = a.getResources().getDisplayMetrics().widthPixels;
        int imgW = Math.round(screenW * 0.92f);
        int imgH = Math.round(imgW * bitmap.getHeight() / (float) Math.max(1, bitmap.getWidth()));

        final LinearLayout box = new LinearLayout(a);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        final ImageView img = new ImageView(a);
        img.setImageBitmap(bitmap);
        img.setScaleType(ImageView.ScaleType.FIT_CENTER);
        box.addView(img, new LinearLayout.LayoutParams(imgW, imgH));

        LinearLayout pill = new LinearLayout(a);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setPadding(dp(a, 14), dp(a, 6), dp(a, 14), dp(a, 6));
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                new int[] {0xEEFF1681, 0xEE7B2FF7});
        g.setCornerRadius(dp(a, 20));
        g.setStroke(dp(a, 2), GOLD);
        pill.setBackground(g);
        TextView who = text(a, name == null ? "Guest" : name, 15, WHITE);
        who.setTypeface(null, Typeface.BOLD);
        who.setSingleLine(true);
        who.setEllipsize(TextUtils.TruncateAt.END);
        who.setMaxWidth(Math.round(screenW * 0.45f));
        pill.addView(who);
        TextView what = text(a, "  entered with " + (entryName == null ? "" : entryName), 13, 0xFFFFE082);
        what.setSingleLine(true);
        pill.addView(what);
        LinearLayout.LayoutParams pl = new LinearLayout.LayoutParams(-2, -2);
        pl.topMargin = -dp(a, 10);
        box.addView(pill, pl);

        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER);
        lp.bottomMargin = dp(a, 120);
        root.addView(box, lp);

        box.setTranslationX(-screenW);
        box.setAlpha(0f);
        box.setScaleX(0.7f);
        box.setScaleY(0.7f);
        final Runnable leave = () -> box.animate().translationX(screenW).alpha(0f).scaleX(0.8f).scaleY(0.8f)
                .setDuration(650).setInterpolator(new DecelerateInterpolator())
                .withEndAction(() -> {
                    root.removeView(box);
                    nextEntry();
                }).start();
        box.animate().translationX(0f).alpha(1f).scaleX(1f).scaleY(1f).setDuration(750)
                .setInterpolator(new OvershootInterpolator(0.9f))
                .withEndAction(() -> {
                    img.animate().scaleX(1.07f).scaleY(1.07f).translationY(-dp(a, 6)).setDuration(450)
                            .withEndAction(() -> img.animate().scaleX(1f).scaleY(1f).translationY(0f)
                                    .setDuration(450).withEndAction(() -> img.animate().scaleX(1.07f)
                                            .scaleY(1.07f).translationY(-dp(a, 6)).setDuration(450)
                                            .withEndAction(() -> img.animate().scaleX(1f).scaleY(1f)
                                                    .translationY(0f).setDuration(450).start())
                                            .start())
                                    .start())
                            .start();
                    MAIN.postDelayed(() -> {
                        if (gone(a) || box.getParent() == null) {
                            entryPlaying = false;
                            ENTRY_QUEUE.clear();
                            return;
                        }
                        leave.run();
                    }, 2000);
                }).start();
    }

    // moving SVGA entry: plays once over the room, then the next one
    private static void showSvgaEntry(Activity a, String name, String entryName, SVGAVideoEntity item) {
        View content = a.findViewById(android.R.id.content);
        if (!(content instanceof FrameLayout)) {
            nextEntry();
            return;
        }
        final FrameLayout root = (FrameLayout) content;
        int screenW = a.getResources().getDisplayMetrics().widthPixels;
        int screenH = a.getResources().getDisplayMetrics().heightPixels;
        double vw = 1, vh = 1;
        try {
            vw = Math.max(1, item.getVideoSize().getWidth());
            vh = Math.max(1, item.getVideoSize().getHeight());
        } catch (RuntimeException | LinkageError ignored) {
        }
        int w = screenW;
        int h = (int) Math.min(screenH * 0.8, w * vh / vw);

        final FrameLayout box = new FrameLayout(a);
        final SVGAImageView anim = new SVGAImageView(a);
        anim.setScaleType(ImageView.ScaleType.FIT_CENTER);
        box.addView(anim, new FrameLayout.LayoutParams(w, h, Gravity.CENTER));

        LinearLayout pill = new LinearLayout(a);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setPadding(dp(a, 14), dp(a, 6), dp(a, 14), dp(a, 6));
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                new int[] {0xEEFF1681, 0xEE7B2FF7});
        g.setCornerRadius(dp(a, 20));
        g.setStroke(dp(a, 2), GOLD);
        pill.setBackground(g);
        TextView who = text(a, name == null ? "Guest" : name, 15, WHITE);
        who.setTypeface(null, Typeface.BOLD);
        who.setSingleLine(true);
        who.setEllipsize(TextUtils.TruncateAt.END);
        who.setMaxWidth(Math.round(screenW * 0.45f));
        pill.addView(who);
        TextView what = text(a, "  entered with " + (entryName == null ? "" : entryName), 13, 0xFFFFE082);
        what.setSingleLine(true);
        pill.addView(what);
        FrameLayout.LayoutParams pl = new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER_HORIZONTAL | Gravity.BOTTOM);
        pl.bottomMargin = dp(a, 150);
        box.addView(pill, pl);
        root.addView(box, new FrameLayout.LayoutParams(-1, -1));

        final boolean[] done = {false};
        final Runnable finish = () -> {
            if (done[0]) {
                return;
            }
            done[0] = true;
            box.animate().alpha(0f).setDuration(300).withEndAction(() -> {
                try {
                    anim.stopAnimation();
                } catch (RuntimeException | LinkageError ignored) {
                }
                root.removeView(box);
                nextEntry();
            }).start();
        };
        try {
            anim.setLoops(1);
            anim.setCallback(new SVGACallback() {
                @Override
                public void onPause() {
                }

                @Override
                public void onFinished() {
                    MAIN.post(finish);
                }

                @Override
                public void onRepeat() {
                }

                @Override
                public void onStep(int frame, double percentage) {
                }
            });
            anim.setVideoItem(item);
            anim.startAnimation();
        } catch (RuntimeException | LinkageError error) {
            Log.e("ATCLIVE", "SVGA entry failed", error);
            finish.run();
            return;
        }
        pill.setAlpha(0f);
        pill.animate().alpha(1f).setDuration(400).start();
        // never stay more than 10 seconds
        MAIN.postDelayed(() -> {
            if (gone(a)) {
                entryPlaying = false;
                ENTRY_QUEUE.clear();
                return;
            }
            finish.run();
        }, 10000);
    }

    // stop everything when the live screen closes
    static void clearEntries() {
        ENTRY_QUEUE.clear();
        entryPlaying = false;
    }

    // ---------- gift banner: every gift in any room flies over every screen ----------

    private static boolean giftBannerOn;
    private static Activity giftTop;
    private static boolean giftShowing;
    private static final ArrayList<JSONObject> GIFT_QUEUE = new ArrayList<>();

    // started once (the home page calls loadBlocked after login)
    static void startGiftBanner(Activity a) {
        if (giftBannerOn) {
            return;
        }
        giftBannerOn = true;
        giftTop = a;
        a.getApplication().registerActivityLifecycleCallbacks(new Application.ActivityLifecycleCallbacks() {
            public void onActivityResumed(Activity act) {
                giftTop = act;
                nextGift();
            }

            public void onActivityPaused(Activity act) {
                if (giftTop == act) {
                    giftTop = null;
                }
            }

            public void onActivityCreated(Activity act, Bundle b) {
            }

            public void onActivityStarted(Activity act) {
            }

            public void onActivityStopped(Activity act) {
            }

            public void onActivitySaveInstanceState(Activity act, Bundle b) {
            }

            public void onActivityDestroyed(Activity act) {
            }
        });
        try {
            final Query q = com.google.firebase.database.FirebaseDatabase.getInstance()
                    .getReference("gift_banner").orderByKey().limitToLast(1);
            // the last old banner is skipped, only new gifts show
            q.addListenerForSingleValueEvent(new ValueEventListener() {
                @Override
                public void onDataChange(DataSnapshot snap) {
                    String old = null;
                    for (DataSnapshot c : snap.getChildren()) {
                        old = c.getKey();
                    }
                    final String skip = old;
                    q.addChildEventListener(new ChildEventListener() {
                        @Override
                        public void onChildAdded(DataSnapshot c, String prev) {
                            if (c.getKey() == null || c.getKey().equals(skip)) {
                                return;
                            }
                            try {
                                JSONObject g = new JSONObject();
                                for (String k : new String[] {"name", "sid", "to", "toSid", "gift", "emoji", "icon", "room", "channel"}) {
                                    Object v = c.child(k).getValue();
                                    g.put(k, v == null ? "" : String.valueOf(v));
                                }
                                Object p = c.child("price").getValue();
                                g.put("price", p instanceof Number ? ((Number) p).longValue() : 0);
                                g.put("audio", Boolean.TRUE.equals(c.child("audio").getValue()));
                                g.put("at", System.currentTimeMillis());
                                GIFT_QUEUE.add(g);
                                if (GIFT_QUEUE.size() > 30) {
                                    GIFT_QUEUE.remove(0);
                                }
                                nextGift();
                            } catch (Exception ignored) {
                            }
                        }

                        public void onChildChanged(DataSnapshot c, String p) {
                        }

                        public void onChildRemoved(DataSnapshot c) {
                        }

                        public void onChildMoved(DataSnapshot c, String p) {
                        }

                        public void onCancelled(DatabaseError e) {
                            Log.e("ATCLIVE", "Gift banner failed", e.toException());
                        }
                    });
                }

                @Override
                public void onCancelled(DatabaseError e) {
                    Log.e("ATCLIVE", "Gift banner failed", e.toException());
                }
            });
        } catch (RuntimeException | LinkageError error) {
            Log.e("ATCLIVE", "Gift banner setup failed", error);
        }
    }

    private static void nextGift() {
        if (giftShowing) {
            return;
        }
        Activity a = giftTop;
        if (a == null || gone(a)) {
            return;
        }
        while (!GIFT_QUEUE.isEmpty()) {
            JSONObject g = GIFT_QUEUE.remove(0);
            // a banner waiting more than a minute (app was closed) is not shown
            if (System.currentTimeMillis() - g.optLong("at") < 60000) {
                giftShowing = true;
                showGift(a, g);
                return;
            }
        }
    }

    private static void giftDone() {
        giftShowing = false;
        MAIN.postDelayed(AppExtras::nextGift, 250);
    }

    private static void bold(SpannableStringBuilder sb, String s) {
        int st = sb.length();
        sb.append(s);
        sb.setSpan(new StyleSpan(Typeface.BOLD), st, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
    }

    private static void showGift(Activity a, JSONObject g) {
        View decor = a.getWindow() == null ? null : a.getWindow().getDecorView();
        if (!(decor instanceof FrameLayout)) {
            giftDone();
            return;
        }
        final FrameLayout root = (FrameLayout) decor;
        long price = g.optLong("price");
        // color by price: small pink, middle purple, big gold
        boolean gold = price >= 1000;
        int[] colors = gold ? new int[] {0xF2FFD54F, 0xF2F0A020}
                : price >= 100 ? new int[] {0xF29B5CFF, 0xF25B2FD0} : new int[] {0xF2FF5FA8, 0xF2FF1681};
        int ink = gold ? 0xFF4A2600 : WHITE;

        LinearLayout pill = new LinearLayout(a);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setPadding(dp(a, 8), dp(a, 5), dp(a, 8), dp(a, 5));
        GradientDrawable bgd = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, colors);
        bgd.setCornerRadius(dp(a, 26));
        bgd.setStroke(dp(a, 2), gold ? 0xFFFFF3B0 : 0x99FFFFFF);
        pill.setBackground(bgd);

        String label = g.optString("gift", "Gift");
        String icon = g.optString("icon");
        String em = g.optString("emoji");
        FrameLayout pic = new FrameLayout(a);
        TextView emoji = text(a, em.isEmpty() ? "🎁" : em, 22, ink);
        pic.addView(emoji, new FrameLayout.LayoutParams(-1, -1));
        if (icon.startsWith("https://")) {
            emoji.setText("");
            ImageView iv = pictureView(a);
            pic.addView(iv, new FrameLayout.LayoutParams(-1, -1));
            loadImage(icon, iv);
        }
        pill.addView(pic, new LinearLayout.LayoutParams(dp(a, 38), dp(a, 38)));

        SpannableStringBuilder sb = new SpannableStringBuilder();
        bold(sb, g.optString("name", "Guest"));
        if (!g.optString("sid").isEmpty()) {
            sb.append(" (ID ").append(g.optString("sid")).append(")");
        }
        sb.append(" sent ");
        bold(sb, label);
        sb.append("\n").append(String.valueOf(price)).append(" coins to ");
        bold(sb, g.optString("to", "Host"));
        if (!g.optString("toSid").isEmpty()) {
            sb.append(" (ID ").append(g.optString("toSid")).append(")");
        }
        TextView line = new TextView(a);
        line.setText(sb);
        line.setTextSize(12);
        line.setTextColor(ink);
        line.setMaxLines(2);
        line.setEllipsize(TextUtils.TruncateAt.END);
        line.setPadding(dp(a, 8), 0, dp(a, 6), 0);
        pill.addView(line, new LinearLayout.LayoutParams(0, -2, 1));

        // Go: open that room (only from the home pages, never from inside a live)
        final String room = g.optString("room");
        final String channel = g.optString("channel");
        if (a instanceof MainActivity && !room.isEmpty() && !channel.isEmpty() && !room.equals(myUid())) {
            TextView go = text(a, "Go", 12, gold ? 0xFFFFE082 : WHITE);
            go.setTypeface(null, Typeface.BOLD);
            go.setPadding(dp(a, 12), dp(a, 5), dp(a, 12), dp(a, 5));
            go.setBackground(bg(a, gold ? 0xFF4A2600 : 0x44000000, 14));
            final boolean audio = g.optBoolean("audio");
            go.setOnClickListener(v -> {
                try {
                    Intent i = new Intent(a, audio ? AudioActivity.class : LiveActivity.class);
                    i.putExtra("isHost", false);
                    i.putExtra("channelName", channel);
                    i.putExtra("hostId", room);
                    a.startActivity(i);
                } catch (RuntimeException error) {
                    Log.e("ATCLIVE", "Gift banner open failed", error);
                }
            });
            pill.addView(go);
        }

        int top = 0;
        int res = a.getResources().getIdentifier("status_bar_height", "dimen", "android");
        if (res > 0) {
            top = a.getResources().getDimensionPixelSize(res);
        }
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-1, -2, Gravity.TOP);
        lp.topMargin = top + dp(a, 58);
        lp.leftMargin = dp(a, 10);
        lp.rightMargin = dp(a, 10);
        root.addView(pill, lp);
        pill.setElevation(dp(a, 20));

        final int screenW = a.getResources().getDisplayMetrics().widthPixels;
        pill.setTranslationX(screenW);
        pill.animate().translationX(0f).setDuration(450).setInterpolator(new DecelerateInterpolator())
                .withEndAction(() -> MAIN.postDelayed(() -> pill.animate().translationX(-screenW)
                        .setDuration(450).withEndAction(() -> {
                            root.removeView(pill);
                            giftDone();
                        }).start(), 3200))
                .start();
    }
}
