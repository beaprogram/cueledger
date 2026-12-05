package io.cueledger;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

public final class MainActivity extends Activity {
    private static final int INK = Color.rgb(239, 244, 244);
    private static final int MUTED = Color.rgb(177, 190, 194);
    private static final int MINT = Color.rgb(168, 239, 203);
    private static final String TOKEN = "cueledger-lab-planner";
    private final ScheduledThreadPoolExecutor worker = new ScheduledThreadPoolExecutor(1);
    private SharedPreferences preferences;
    private JSONObject state;
    private String replica;
    private String root;
    private volatile boolean paused;
    private volatile boolean closed;
    private String focus = "";
    private String lastBoard = "";
    private int draftBase;
    private String reviewedKey="";
    private boolean editing;
    private boolean binding;
    private TextView status;
    private TextView live;
    private TextView delivery;
    private TextView detail;
    private Button network;
    private Button save;
    private Button restore;
    private EditText note;
    private LinearLayout order;
    private JSONObject shown = new JSONObject();

    @Override public void onCreate(Bundle input) {
        super.onCreate(input);
        preferences = getSharedPreferences("cueledger", MODE_PRIVATE);
        replica = preferences.getString("replica", null);
        if (replica == null) {
            replica = UUID.randomUUID().toString();
            preferences.edit().putString("replica", replica).apply();
        }
        String supplied = getIntent().getStringExtra("endpoint");
        root = endpoint(supplied == null ? "http://10.0.2.2:8771" : supplied);
        paused = preferences.getBoolean("offline", false);
        state = decode(preferences.getString("data", "{}"));
        if (!state.has("pending")) {
            put(state,"snapshot",new JSONObject());
            put(state,"pending",new JSONArray());
            put(state,"conflicts",new JSONArray());
        }
        renderFrame();
        publish("Connecting");
        worker.scheduleWithFixedDelay(this::sync,0,1100,TimeUnit.MILLISECONDS);
    }

    private String endpoint(String value) {
        try {
            URI uri = URI.create(value);
            if (!(uri.getScheme().equals("http") || uri.getScheme().equals("https")) ||
                uri.getHost() == null || uri.getUserInfo() != null ||
                uri.getQuery() != null || uri.getFragment() != null ||
                !(uri.getPath().isEmpty() || uri.getPath().equals("/"))) throw new IllegalArgumentException();
            return uri.getScheme()+"://"+uri.getRawAuthority();
        } catch (RuntimeException invalid) {
            return "http://10.0.2.2:8771";
        }
    }

    private void renderFrame() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.rgb(16,21,24));
        scroll.setFillViewport(true);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(dp(18),dp(20),dp(18),dp(26));
        scroll.setOnApplyWindowInsetsListener((view,insets)->{
            if (android.os.Build.VERSION.SDK_INT < 30) return insets;
            android.graphics.Insets bars=insets.getInsets(android.view.WindowInsets.Type.systemBars());
            android.graphics.Insets ime=insets.getInsets(android.view.WindowInsets.Type.ime());
            layout.setPadding(dp(18)+bars.left,dp(20)+bars.top,
                    dp(18)+bars.right,dp(26)+Math.max(bars.bottom,ime.bottom));
            return insets;
        });
        scroll.addView(layout);
        addLabel(layout,"CueLedger",28,INK);
        addLabel(layout,"PLANNER STATION",13,MINT);
        status = addLabel(layout,"Connecting",14,MUTED);
        live = addLabel(layout,"No live cue",18,INK);
        network = button(layout,"Go offline",view->{
            paused = !paused;
            network.setText(paused ? "Reconnect" : "Go offline");
            worker.execute(()->{
                preferences.edit().putBoolean("offline",paused).commit();
                sync();
            });
        });
        addLabel(layout,"Running order",20,INK);
        order=new LinearLayout(this);
        order.setOrientation(LinearLayout.VERTICAL);
        layout.addView(order);
        detail=addLabel(layout,"Select a cue",18,INK);
        note=new EditText(this);
        note.setHint("Cue note");
        note.setTextColor(INK);
        note.setHintTextColor(MUTED);
        note.setMinLines(2);
        note.setContentDescription("Cue note");
        note.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(220)});
        note.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            @Override public void onTextChanged(CharSequence s,int start,int before,int count) {
                if (!binding) { editing=true; save.setEnabled(!focus.isEmpty()); }
            }
            @Override public void afterTextChanged(Editable value) {}
        });
        layout.addView(note);
        save=button(layout,"Save note",view->queueNote());
        save.setEnabled(false);
        delivery=addLabel(layout,"0 queued · 0 to review",14,MUTED);
        restore=button(layout,"Open saved conflict",view->openConflict());
        restore.setVisibility(View.GONE);
        setContentView(scroll);
    }

    private void queueNote() {
        JSONObject cue=find(focus);
        if (!cue.optString("status").equals("queued")) return;
        final String cueId=focus;
        final String value=note.getText().toString();
        final int version=draftBase;
        final String previousConflict=reviewedKey;
        save.setEnabled(false);
        note.setEnabled(false);
        worker.execute(()->{
            JSONArray pending=state.optJSONArray("pending");
            if (pending.length()>=50) {
                publish("Outbox full. Reconnect before adding more edits.");
                runOnUiThread(()->{if (focus.equals(cueId)) {note.setEnabled(true);save.setEnabled(true);}});
                return;
            }
            JSONObject command=new JSONObject();
            put(command,"kind","note");
            put(command,"cue",cueId);
            put(command,"text",value);
            put(command,"base",version);
            JSONObject envelope=new JSONObject();
            put(envelope,"replica",replica);
            put(envelope,"key",UUID.randomUUID().toString());
            put(envelope,"command",command);
            JSONObject before=decode(state.toString());
            pending.put(envelope);
            JSONArray conflicts=state.optJSONArray("conflicts");
            for (int i=0;i<conflicts.length();i++) {
                if (conflicts.optJSONObject(i).optString("key").equals(previousConflict) && !previousConflict.isEmpty()) {
                    conflicts.remove(i);
                    break;
                }
            }
            if (!persist()) {
                state=before;
                publish("Unable to save the draft on this device.");
                runOnUiThread(()->{if (focus.equals(cueId)) {note.setEnabled(true);save.setEnabled(true);}});
                return;
            }
            runOnUiThread(()->{
                if (!focus.equals(cueId)) return;
                editing=false;
                reviewedKey="";
                note.setEnabled(find(cueId).optString("status").equals("queued"));
            });
            publish(paused ? "Offline · draft saved" : "Draft saved");
            sync();
        });
    }

    private void sync() {
        if (closed) return;
        if (paused) {publish("Offline");return;}
        try {
            JSONObject board=request("/v1/state",null);
            JSONObject before=state.optJSONObject("snapshot");
            if (before != null && board.optInt("revision") < before.optInt("revision")) {
                publish("Server is behind this device");
                return;
            }
            put(state,"snapshot",board);
            if (!persist()) {publish("Could not persist the board");return;}
            JSONArray pending=state.optJSONArray("pending");
            while (pending.length()>0 && !paused && !closed) {
                JSONObject envelope=pending.getJSONObject(0);
                JSONObject result=request("/v1/commands",envelope);
                JSONObject decision=result.getJSONObject("decision");
                JSONObject old=decode(state.toString());
                if (!decision.optBoolean("ok")) {
                    JSONObject conflict=new JSONObject();
                    put(conflict,"key",envelope.getString("key"));
                    put(conflict,"command",envelope.getJSONObject("command"));
                    put(conflict,"code",decision.getString("code"));
                    JSONArray conflicts=state.optJSONArray("conflicts");
                    conflicts.put(conflict);
                    if (conflicts.length()>30) conflicts.remove(0);
                }
                pending.remove(0);
                JSONObject snapshot=result.getJSONObject("snapshot");
                if (snapshot.optInt("revision")>=state.getJSONObject("snapshot").optInt("revision")) put(state,"snapshot",snapshot);
                if (!persist()) {state=old;publish("Could not persist the receipt");return;}
            }
            publish(paused ? "Offline" : "Synced");
        } catch (Exception unavailable) {
            publish("Connection interrupted · retrying");
        }
    }

    private JSONObject request(String path,JSONObject data) throws Exception {
        HttpURLConnection conn=(HttpURLConnection)URI.create(root+path).toURL().openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(2200);
        conn.setReadTimeout(2200);
        conn.setRequestProperty("Authorization","Bearer "+TOKEN);
        try {
            if (data!=null) {
                byte[] content=data.toString().getBytes(StandardCharsets.UTF_8);
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type","application/json");
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(content.length);
                try (var output=conn.getOutputStream()) {output.write(content);}
            }
            int code=conn.getResponseCode();
            if (code!=200 && (data==null || code!=409 && code!=403)) throw new IllegalStateException("HTTP "+code);
            try (InputStream input=code==200 ? conn.getInputStream() : conn.getErrorStream()) {
                if (input==null) throw new IOException("Missing response body");
                ByteArrayOutputStream body=new ByteArrayOutputStream();
                byte[] buffer=new byte[4096];
                for (int count;(count=input.read(buffer))!=-1;) {
                    if (body.size()+count>200000) throw new IOException("Response too large");
                    body.write(buffer,0,count);
                }
                return new JSONObject(new String(body.toByteArray(),StandardCharsets.UTF_8));
            }
        } finally {conn.disconnect();}
    }

    private boolean persist() {
        return preferences.edit().putString("data",state.toString()).commit();
    }

    private void publish(String connection) {
        String copy=state.toString();
        runOnUiThread(()->{
            if (closed) return;
            shown=decode(copy);
            JSONObject snapshot=shown.optJSONObject("snapshot");
            if (snapshot==null) return;
            status.setText(connection+" · Revision "+snapshot.optInt("revision"));
            network.setText(paused ? "Reconnect" : "Go offline");
            JSONArray pending=shown.optJSONArray("pending");
            JSONArray conflicts=shown.optJSONArray("conflicts");
            delivery.setText(pending.length()+" queued · "+conflicts.length()+" to review");
            restore.setVisibility(conflicts.length()>0 ? View.VISIBLE : View.GONE);
            if (!lastBoard.equals(snapshot.toString())) {
                lastBoard=snapshot.toString();
                order.removeAllViews();
                String current="No live cue";
                JSONArray cues=snapshot.optJSONArray("cues");
                if (cues!=null) for (int i=0;i<cues.length();i++) {
                    JSONObject cue=cues.optJSONObject(i);
                    String id=cue.optString("id");
                    if (cue.optString("status").equals("live")) current="Live · "+cue.optString("title");
                    button(order,String.format(java.util.Locale.ROOT,"%02d",i+1)+"  "+cue.optString("title")+"  ·  "+cue.optString("status"),
                            view->select(id));
                }
                live.setText(current);
                if (focus.isEmpty() && cues!=null && cues.length()>0) select(cues.optJSONObject(0).optString("id"));
                else if (!editing) select(focus);
            }
        });
    }

    private void openConflict() {
        JSONArray conflicts=shown.optJSONArray("conflicts");
        if (conflicts==null || conflicts.length()==0) return;
        JSONObject conflict=conflicts.optJSONObject(conflicts.length()-1);
        JSONObject command=conflict.optJSONObject("command");
        if (command==null) return;
        select(command.optString("cue"));
        if (find(focus).optString("status").equals("queued")) {
            reviewedKey=conflict.optString("key");
            note.setText(command.optString("text"));
        }
    }

    private void select(String id) {
        JSONObject value=find(id);
        if (value.length()==0) return;
        focus=id;
        reviewedKey="";
        draftBase=value.optInt("version");
        detail.setText(value.optString("title")+" · Version "+draftBase);
        binding=true;
        note.setText(value.optString("note"));
        note.setEnabled(value.optString("status").equals("queued"));
        binding=false;
        editing=false;
        save.setEnabled(false);
    }

    private JSONObject find(String id) {
        JSONObject snapshot=shown.optJSONObject("snapshot");
        JSONArray cues=snapshot==null ? null : snapshot.optJSONArray("cues");
        if (cues!=null) for (int i=0;i<cues.length();i++) {
            JSONObject cue=cues.optJSONObject(i);
            if (cue.optString("id").equals(id)) return cue;
        }
        return new JSONObject();
    }

    private static JSONObject decode(String value) {
        try {return new JSONObject(value);} catch(JSONException invalid) {return new JSONObject();}
    }
    private static void put(JSONObject object,String key,Object value) {
        try {object.put(key,value);} catch(JSONException invalid) {throw new IllegalArgumentException(invalid);}
    }
    private int dp(int amount) {return Math.round(amount*getResources().getDisplayMetrics().density);}
    private TextView addLabel(LinearLayout layout,String text,int size,int color) {
        TextView label=new TextView(this);
        label.setText(text);label.setTextSize(size);label.setTextColor(color);
        label.setPadding(0,dp(7),0,dp(7));
        layout.addView(label);
        return label;
    }
    private Button button(LinearLayout layout,String title,View.OnClickListener action) {
        Button button=new Button(this);
        button.setAllCaps(false);
        button.setText(title);
        button.setOnClickListener(action);
        layout.addView(button);
        return button;
    }
    @Override protected void onDestroy() {
        closed=true;
        worker.shutdownNow();
        super.onDestroy();
    }
}
