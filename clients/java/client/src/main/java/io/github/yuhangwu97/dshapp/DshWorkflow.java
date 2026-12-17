package io.github.yuhangwu97.dshapp;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;

/**
 * Reusable, immutable, strongly-typed local workflow pipeline supporting sequential steps,
 * conditional branching, and bounded parallel fan-out with fail-fast cancellation.
 *
 * <p>Workflow instances store no per-run state and may be executed concurrently across threads.
 * No implicit retries, persistence, or rollback are performed.
 *
 * @param <I> initial workflow input type
 * @param <O> output type produced by the last stage
 */
public final class DshWorkflow<I, O> {
    public static final int DEFAULT_CONCURRENCY = 4;

    private static final AtomicInteger WORKER_IDS = new AtomicInteger();

    /** Single workflow transformation step. */
    @FunctionalInterface
    public interface Step<T, R> {
        R apply(T input) throws Exception;
    }

    /** Wraps checked step failures or failures from explicitly named steps. */
    public static final class WorkflowException extends RuntimeException {
        private final String step;

        public WorkflowException(String step, Throwable cause) {
            super(step == null ? "DSH workflow failed" : "DSH workflow failed at " + step, cause);
            this.step = step;
        }

        /** Name of the failed step or parallel task, or {@code null} if unnamed. */
        public String step() {
            return step;
        }
    }

    @FunctionalInterface
    private interface Stage<I, O> {
        O execute(I input, BooleanSupplier cancelled) throws Exception;
    }

    private final Stage<I, O> stage;

    private DshWorkflow(Stage<I, O> stage) {
        this.stage = stage;
    }

    /** Starts a new empty workflow pipeline whose output equals its input. */
    public static <I> DshWorkflow<I, I> create() {
        return new DshWorkflow<>((input, cancelled) -> {
            checkCancelled(cancelled);
            return input;
        });
    }

    /** Starts a new workflow pipeline with a first step. */
    public static <I, O> DshWorkflow<I, O> from(Step<I, O> first) {
        return DshWorkflow.<I>create().step(first);
    }

    /** Starts a new workflow pipeline with a named first step. */
    public static <I, O> DshWorkflow<I, O> from(String name, Step<I, O> first) {
        return DshWorkflow.<I>create().step(name, first);
    }

    /** Appends a sequential step transforming the current output. */
    public <N> DshWorkflow<I, N> step(Step<O, N> next) {
        if (next == null) {
            throw new IllegalArgumentException("Workflow step must not be null");
        }
        return new DshWorkflow<>((input, cancelled) -> {
            O value = stage.execute(input, cancelled);
            checkCancelled(cancelled);
            return next.apply(value);
        });
    }

    /** Appends a named sequential step. Failures are wrapped in {@link WorkflowException} with {@code name}. */
    public <N> DshWorkflow<I, N> step(String name, Step<O, N> next) {
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("Workflow step name must not be blank");
        }
        if (next == null) {
            throw new IllegalArgumentException("Workflow step must not be null");
        }
        return new DshWorkflow<>((input, cancelled) -> {
            O value = stage.execute(input, cancelled);
            checkCancelled(cancelled);
            try {
                return next.apply(value);
            } catch (CancellationException e) {
                throw e;
            } catch (Exception e) {
                throw new WorkflowException(name, e);
            }
        });
    }

    /**
     * Evaluates {@code predicate} on the previous output and runs exactly one of {@code onTrue} or {@code onFalse}.
     */
    public <R> DshWorkflow<I, R> branch(Predicate<O> predicate,
                                        Step<O, ? extends R> onTrue,
                                        Step<O, ? extends R> onFalse) {
        if (predicate == null || onTrue == null || onFalse == null) {
            throw new IllegalArgumentException("Workflow branch predicate and handlers must not be null");
        }
        return new DshWorkflow<>((input, cancelled) -> {
            O value = stage.execute(input, cancelled);
            checkCancelled(cancelled);
            boolean choice = predicate.test(value);
            checkCancelled(cancelled);
            return choice ? onTrue.apply(value) : onFalse.apply(value);
        });
    }

    /**
     * Evaluates {@code predicate} on the previous output; runs {@code onTrue} when true or preserves the value when false.
     */
    public DshWorkflow<I, O> branch(Predicate<O> predicate, Step<O, O> onTrue) {
        if (predicate == null || onTrue == null) {
            throw new IllegalArgumentException("Workflow branch predicate and handler must not be null");
        }
        return branch(predicate, onTrue, value -> value);
    }

    /**
     * Executes independent named tasks sharing the previous output using {@value #DEFAULT_CONCURRENCY} max concurrency.
     */
    public DshWorkflow<I, Map<String, Object>> parallel(Map<String, Step<O, ?>> tasks) {
        return parallel(tasks, DEFAULT_CONCURRENCY);
    }

    /**
     * Executes independent named tasks sharing the previous output on a bounded {@link ExecutorService}.
     * On the first error (or cancellation), unstarted tasks are skipped and active workers are interrupted
     * immediately; all active workers finish unwinding before {@link #run} settles.
     */
    public DshWorkflow<I, Map<String, Object>> parallel(Map<String, Step<O, ?>> tasks, int concurrency) {
        if (concurrency < 1) {
            throw new IllegalArgumentException("Parallel concurrency must be at least 1");
        }
        if (tasks == null || tasks.isEmpty()) {
            throw new IllegalArgumentException("Parallel workflow stage requires at least one named task");
        }
        var entries = new ArrayList<Map.Entry<String, Step<O, ?>>>(tasks.size());
        for (var entry : tasks.entrySet()) {
            if (entry.getKey() == null || entry.getKey().isBlank() || entry.getValue() == null) {
                throw new IllegalArgumentException("Parallel tasks require non-blank names and non-null steps");
            }
            entries.add(Map.entry(entry.getKey(), entry.getValue()));
        }
        var snapshot = List.copyOf(entries);

        return new DshWorkflow<>((input, cancelled) -> {
            O value = stage.execute(input, cancelled);
            checkCancelled(cancelled);
            return runParallel(snapshot, value, concurrency, cancelled);
        });
    }

    /** Executes the workflow synchronously on the calling thread (plus bounded worker threads for parallel stages). */
    public O run(I input) {
        return run(input, () -> false);
    }

    /**
     * Executes the workflow synchronously with cooperative cancellation.
     * Both {@code cancelled} and {@link Thread#isInterrupted()} are checked between stages and parallel tasks.
     */
    public O run(I input, BooleanSupplier cancelled) {
        if (cancelled == null) {
            throw new IllegalArgumentException("Cancellation predicate must not be null");
        }
        try {
            checkCancelled(cancelled);
            O result = stage.execute(input, cancelled);
            checkCancelled(cancelled);
            return result;
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new WorkflowException(null, e);
        }
    }

    private static <O> Map<String, Object> runParallel(
            List<Map.Entry<String, Step<O, ?>>> entries,
            O input,
            int concurrency,
            BooleanSupplier cancelled) {
        int poolSize = Math.min(concurrency, entries.size());
        Object[] results = new Object[entries.size()];
        AtomicInteger nextIndex = new AtomicInteger(0);
        AtomicBoolean stop = new AtomicBoolean(false);
        AtomicReference<Throwable> firstError = new AtomicReference<>();
        AtomicReference<String> failedKey = new AtomicReference<>();
        CountDownLatch workersDone = new CountDownLatch(poolSize);

        ExecutorService pool = Executors.newFixedThreadPool(poolSize, r -> {
            Thread t = new Thread(r, "dsh-workflow-worker-" + WORKER_IDS.incrementAndGet());
            t.setDaemon(true);
            return t;
        });

        try {
            for (int w = 0; w < poolSize; w++) {
                pool.execute(() -> {
                    try {
                        while (!stop.get() && !Thread.currentThread().isInterrupted()) {
                            if (cancelled.getAsBoolean()) {
                                if (firstError.compareAndSet(null, new CancellationException("DSH workflow cancelled"))) {
                                    stop.set(true);
                                    pool.shutdownNow();
                                }
                                return;
                            }
                            int idx = nextIndex.getAndIncrement();
                            if (idx >= entries.size()) {
                                return;
                            }
                            var entry = entries.get(idx);
                            try {
                                results[idx] = entry.getValue().apply(input);
                            } catch (Throwable t) {
                                if (firstError.compareAndSet(null, t)) {
                                    failedKey.set(entry.getKey());
                                    stop.set(true);
                                    pool.shutdownNow();
                                }
                                return;
                            }
                        }
                    } finally {
                        workersDone.countDown();
                    }
                });
            }

            pool.shutdown();
            try {
                workersDone.await();
            } catch (InterruptedException e) {
                stop.set(true);
                pool.shutdownNow();
                Thread.currentThread().interrupt();
                boolean interruptedAgain = false;
                while (true) {
                    try {
                        workersDone.await();
                        break;
                    } catch (InterruptedException ignored) {
                        interruptedAgain = true;
                    }
                }
                if (interruptedAgain) {
                    Thread.currentThread().interrupt();
                }
                throw new CancellationException("DSH workflow interrupted");
            }
        } finally {
            pool.shutdownNow();
        }

        Throwable error = firstError.get();
        if (error != null) {
            if (error instanceof RuntimeException re) throw re;
            if (error instanceof Error err) throw err;
            throw new WorkflowException(failedKey.get(), error);
        }
        checkCancelled(cancelled);

        var ordered = new LinkedHashMap<String, Object>(entries.size());
        for (int i = 0; i < entries.size(); i++) {
            ordered.put(entries.get(i).getKey(), results[i]);
        }
        return Collections.unmodifiableMap(ordered);
    }

    private static void checkCancelled(BooleanSupplier cancelled) {
        if (Thread.currentThread().isInterrupted() || cancelled.getAsBoolean()) {
            throw new CancellationException("DSH workflow cancelled");
        }
    }
}
