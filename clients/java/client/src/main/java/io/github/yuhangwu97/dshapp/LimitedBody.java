package io.github.yuhangwu97.dshapp;

import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.util.List;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;

/** Stop reading oversized replies before materializing the complete body, including chunked replies. */
final class LimitedBody implements HttpResponse.BodySubscriber<byte[]> {
    private final HttpResponse.BodySubscriber<byte[]> sink = HttpResponse.BodySubscribers.ofByteArray();
    private final int status;
    private int remaining = 4 * 1024 * 1024;
    private Flow.Subscription upstream;

    LimitedBody(HttpResponse.ResponseInfo info) {
        this.status = info.statusCode();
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
                sink.onError(new DshException(status, "RESPONSE_TOO_LARGE"));
                return;
            }
        }
        sink.onNext(chunks);
    }

    @Override public void onError(Throwable error) { sink.onError(error); }
    @Override public void onComplete() { sink.onComplete(); }
}
