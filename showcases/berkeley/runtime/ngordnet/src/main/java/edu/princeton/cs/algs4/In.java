package edu.princeton.cs.algs4;

/** The algs4 line-input methods the course constructors call, backed by an in-memory file. */
public final class In {
    private final String rows;
    private int next;

    public In(String rows) {
        this.rows = rows;
    }

    public boolean hasNextLine() {
        return next < rows.length();
    }

    public boolean isEmpty() {
        return !hasNextLine();
    }

    public String readLine() {
        int end = rows.indexOf('\n', next);
        if (end < 0) {
            end = rows.length();
        }
        String row = rows.substring(next, end);
        next = end + 1;
        return row;
    }
}
