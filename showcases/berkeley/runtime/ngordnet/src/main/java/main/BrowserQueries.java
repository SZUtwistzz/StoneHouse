package main;

import browser.NgordnetQuery;
import java.util.Collections;
import java.util.Map;
import java.util.Set;
import ngrams.NGramMap;
import ngrams.TimeSeries;
import org.teavm.jso.JSBody;
import org.teavm.jso.JSExport;
import org.teavm.jso.JSObject;

/** Browser entry points over the Project 2A and 2B coursework. */
public final class BrowserQueries {
    @JSExport
    public static JSObject history(String word, int start, int end, String wordRows, String totalRows) {
        NGramMap map = new NGramMap(wordRows, totalRows);
        TimeSeries counts = map.countHistory(word, start, end);
        TimeSeries weights = map.weightHistory(word, start, end);
        NgordnetQuery query = new NgordnetQuery(Collections.singletonList(word), start, end, 0);
        String line = new HistoryTextHandler(map).handle(query);
        JSObject series = series(word, !map.countHistory(word).isEmpty(), line.substring(0, line.length() - 1));
        for (Map.Entry<Integer, Double> point : counts.entrySet()) {
            int year = point.getKey();
            appendPoint(series, year, point.getValue(), weights.get(year) * 1_000_000);
        }
        return series;
    }

    @JSExport
    public static int[] senseIds(String word, String synsetRows) {
        WordNetReader reader = new WordNetReader("", synsetRows);
        return integers(reader.browserSenseIds(word));
    }

    @JSExport
    public static int[] childIds(int parent, String edgeRows) {
        WordNetReader reader = new WordNetReader(edgeRows, "");
        return integers(reader.browserNeighbors(parent));
    }

    private static int[] integers(Set<Integer> ids) {
        int[] result = new int[ids.size()];
        int index = 0;
        for (int id : ids) {
            result[index++] = id;
        }
        return result;
    }

    @JSBody(params = {"word", "known", "text"}, script = "return { word: word, known: known, text: text, points: [] };")
    private static native JSObject series(String word, boolean known, String text);

    @JSBody(params = {"series", "year", "count", "perMillion"},
            script = "series.points.push({ year: year, count: count, perMillion: perMillion });")
    private static native void appendPoint(JSObject series, int year, double count, double perMillion);
}
