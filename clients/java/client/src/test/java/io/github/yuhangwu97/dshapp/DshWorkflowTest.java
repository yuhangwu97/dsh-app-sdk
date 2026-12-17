package io.github.yuhangwu97.dshapp;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

class DshWorkflowTest {
    @Test void runsSequentialStepsAndBranching() {
        var workflow = DshWorkflow.<String>create()
                .step(String::trim)
                .step(String::length)
                .branch(
                        len -> len >= 5,
                        len -> "long:" + len,
                        len -> "short:" + len
                )
                .branch(s -> s.startsWith("long:"), String::toUpperCase);

        assertEquals("LONG:5", workflow.run("  hello  "));
        assertEquals("short:2", workflow.run(" hi "));
    }

    @Test void namedStepsWrapFailuresWithStepName() {
        var workflow = DshWorkflow.<String>create()
                .step("validate", input -> {
                    if (input.isBlank()) throw new IllegalStateException("blank");
                    return input;
                })
                .step("enrich", input -> {
                    throw new IOException("disk unavailable");
                });

        var ex = assertThrows(DshWorkflow.WorkflowException.class, () -> workflow.run("ok"));
        assertEquals("enrich", ex.step());
        assertInstanceOf(IOException.class, ex.getCause());
    }

    @Test void parallelPreservesOrderAndRespectsConcurrencyBound() {
        var active = new AtomicInteger();
        var maxActive = new AtomicInteger();
        var tasks = new LinkedHashMap<String, DshWorkflow.Step<String, ?>>();
        for (int i = 1; i <= 6; i++) {
            final int id = i;
            tasks.put("t" + id, input -> {
                int current = active.incrementAndGet();
                maxActive.accumulateAndGet(current, Math::max);
                try {
                    Thread.sleep(25);
                    return id == 4 ? null : input + "-" + id;
                } finally {
                    active.decrementAndGet();
                }
            });
        }

        var workflow = DshWorkflow.<String>create().parallel(tasks, 2);
        Map<String, Object> result = workflow.run("item");

        assertEquals(List.of("t1", "t2", "t3", "t4", "t5", "t6"), List.copyOf(result.keySet()));
        assertEquals("item-1", result.get("t1"));
        assertNull(result.get("t4"));
        assertEquals("item-6", result.get("t6"));
        assertTrue(maxActive.get() <= 2, "Expected maxActive <= 2 but was " + maxActive.get());
        assertEquals(2, maxActive.get());
        assertThrows(UnsupportedOperationException.class, () -> result.put("extra", "x"));
    }

    @Test void parallelCancelsActiveSiblingsAndSkipsQueuedTasksOnFirstError() {
        var siblingStarted = new CountDownLatch(1);
        var siblingInterrupted = new AtomicBoolean(false);
        var siblingCleanedUp = new AtomicBoolean(false);
        var queuedStarted = new AtomicInteger(0);

        var tasks = new LinkedHashMap<String, DshWorkflow.Step<String, ?>>();
        tasks.put("failFast", input -> {
            assertTrue(siblingStarted.await(5, TimeUnit.SECONDS));
            throw new DshException(403, "DENIED", "req-wf-1");
        });
        tasks.put("slowSibling", input -> {
            siblingStarted.countDown();
            try {
                Thread.sleep(10_000);
                return "never";
            } catch (InterruptedException e) {
                siblingInterrupted.set(true);
                Thread.currentThread().interrupt();
                return "cancelled";
            } finally {
                siblingCleanedUp.set(true);
            }
        });
        tasks.put("queued1", input -> {
            queuedStarted.incrementAndGet();
            return "q1";
        });
        tasks.put("queued2", input -> {
            queuedStarted.incrementAndGet();
            return "q2";
        });

        var workflow = DshWorkflow.<String>create().parallel(tasks, 2);
        var ex = assertThrows(DshException.class, () -> workflow.run("go"));

        assertEquals(403, ex.status());
        assertEquals("DENIED", ex.code());
        assertEquals("req-wf-1", ex.requestId());
        assertTrue(siblingInterrupted.get(), "Active sibling should be interrupted immediately");
        assertTrue(siblingCleanedUp.get(), "run() should wait for active sibling cleanup before settling");
        assertEquals(0, queuedStarted.get(), "Queued tasks must not start after first error");
    }

    @Test void supportsCooperativeCancellationAndConcurrentReuse() throws Exception {
        var stepRan = new AtomicBoolean(false);
        var cancelledWf = DshWorkflow.<String>create().step(s -> {
            stepRan.set(true);
            return s;
        });
        assertThrows(CancellationException.class, () -> cancelledWf.run("x", () -> true));
        assertFalse(stepRan.get());

        // Reusable across concurrent callers with no shared state.
        var reusable = DshWorkflow.from((Integer n) -> n * 2)
                .parallel(Map.of("plus1", n -> n + 1, "sq", n -> n * n), 2)
                .step(m -> (Integer) m.get("plus1") + (Integer) m.get("sq"));

        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            List<Future<Integer>> futures = List.of(
                    pool.submit(() -> reusable.run(1)), // 2 -> 3 + 4 = 7
                    pool.submit(() -> reusable.run(2)), // 4 -> 5 + 16 = 21
                    pool.submit(() -> reusable.run(3)), // 6 -> 7 + 36 = 43
                    pool.submit(() -> reusable.run(4))  // 8 -> 9 + 64 = 73
            );
            assertEquals(7, futures.get(0).get());
            assertEquals(21, futures.get(1).get());
            assertEquals(43, futures.get(2).get());
            assertEquals(73, futures.get(3).get());
        } finally {
            pool.shutdownNow();
        }
    }

    @Test void validatesWorkflowConstructionArguments() {
        var base = DshWorkflow.<String>create();
        assertThrows(IllegalArgumentException.class, () -> base.step(null));
        assertThrows(IllegalArgumentException.class, () -> base.step(" ", s -> s));
        assertThrows(IllegalArgumentException.class, () -> base.branch(null, s -> s, s -> s));
        assertThrows(IllegalArgumentException.class, () -> base.branch(s -> true, null, s -> s));
        assertThrows(IllegalArgumentException.class, () -> base.parallel(Map.of(), 2));
        assertThrows(IllegalArgumentException.class, () -> base.parallel(Map.of("a", s -> s), 0));
        assertThrows(IllegalArgumentException.class, () -> base.parallel(Map.of(" ", s -> s), 2));
    }
}
