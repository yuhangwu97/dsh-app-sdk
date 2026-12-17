package io.github.yuhangwu97.dshapp;

import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.util.List;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;

/** Stop reading oversized replies before materializing the complete body, including chunked replies. */
final class LimitedBody implements HttpResponse.BodySubscriber<byte[]> {
    static final int MAX_BYTES = 4 * 1024 * 1024;

    private final HttpResponse.BodySubscriber<byte[]> sink = HttpResponse.BodySubscribers.ofByteArray();
    private final int status;
    private final String requestId;
    private int remaining = MAX_BYTES;
    private Flow.Subscription upstream;

    LimitedBody(HttpResponse.ResponseInfo info) {
        this.status = info.statusCode();
        this.requestId = DshClient.sanitizeRequestId(info.headers().firstValue("X-Request-Id").orElse(null));
    }

    @Override public CompletionStage<byte[]> getBody() { return sink.getBody(); }

    @Override public void onSubscribe(Flow.Subscription subscription) {
        upstream = subscription;
        sink.onSubscribe(subscription);
    }

    @Override public void onNext(List<ByteBuffer> chunks) {
        for (var chunk : chunks) {
            remaining -= chunk.remaining();
            if (remaining < 0) {
                upstream.cancel();
                sink.onError(new DshException(status, "RESPONSE_TOO_LARGE", requestId));
                return;
            }
        }
        sink.onNext(chunks);
    }

    @Override public void onError(Throwable error) { sink.onError(error); }
    @Override public void onComplete() { sink.onComplete(); }
}
