package browser;

/** The handler entry point used by the static worker. Spark's HTTP route is unnecessary here. */
public abstract class NgordnetQueryHandler {
    public abstract String handle(NgordnetQuery query);
}
