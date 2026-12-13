package com.pulsemusic.host;
import java.text.SimpleDateFormat;
import java.util.*;

public class LogBus {
    private static final LinkedList<String> LINES = new LinkedList<>();
    public static synchronized void add(String tag, String msg) {
        String ts = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date());
        LINES.add("[" + ts + "] [" + tag + "] " + msg);
        while (LINES.size() > 250) LINES.removeFirst();
    }
    public static synchronized List<String> getAll() { return new ArrayList<>(LINES); }
    public static synchronized void clear() { LINES.clear(); add("SYS", "Wyczyszczono logi"); }
}
