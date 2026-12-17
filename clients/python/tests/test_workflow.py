import asyncio
import threading
import time
import unittest
from concurrent.futures import CancelledError

from dsh_app_sdk import AsyncWorkflow, ClientError, Step, StepError, Workflow


class WorkflowTests(unittest.TestCase):
    def test_branches_and_fresh_state(self):
        flow = Workflow[int](
            Step("add", lambda n: n + 1),
            Step("branch", lambda n: n * 2, when=lambda n: n > 0, otherwise=lambda n: -n),
            Step("optional", lambda n: n * 2, when=lambda n: n == 4),
        )
        self.assertEqual(flow.run(1), 8)
        self.assertEqual(flow.run(-2), 1)
        self.assertEqual(flow.run(2), 6)

    def test_validation_before_start(self):
        step = Step("a", self.fail)
        for definition in (
            (), (step, step), (Step(" ", self.fail),), (Step("a", None),),
            (Step("a", self.fail, otherwise=self.fail),), (Step("a", self.fail, when=0),),
        ):
            with self.assertRaises(ValueError):
                Workflow(*definition)

    def test_wrong_predicate_does_not_run_either_branch(self):
        flow = Workflow(Step("choose", self.fail, when=lambda _: "yes", otherwise=self.fail))
        with self.assertRaises(StepError) as caught:
            flow.run(1)
        self.assertIsInstance(caught.exception.__cause__, TypeError)

    def test_failure_exposes_cause_and_stops_the_workflow(self):
        calls = []

        def fail(value):
            calls.append(value)
            raise ClientError(403, "DENIED")

        flow = Workflow(Step("publish", fail), Step("after", self.fail))
        with self.assertRaises(StepError) as caught:
            flow.run("private")
        self.assertEqual(caught.exception.step, "publish")
        self.assertEqual(caught.exception.__cause__.code, "DENIED")
        self.assertNotIn("private", str(caught.exception))
        self.assertEqual(calls, ["private"])

    def test_cancellation_between_steps_and_before_start(self):
        stop = threading.Event()
        calls = []

        def cancel(value):
            stop.set()
            calls.append(value)
            return value

        flow = Workflow(Step("cancel", cancel), Step("after", self.fail))
        for _ in range(2):
            with self.assertRaises(CancelledError):
                flow.run(1, cancelled=stop.is_set)
        self.assertEqual(calls, [1])

    def test_parallel_bounds_concurrency_preserves_key_order_and_chains(self):
        lock = threading.Lock()
        active = 0
        max_active = 0

        def make_task(delay, factor):
            def task(n):
                nonlocal active, max_active
                with lock:
                    active += 1
                    max_active = max(max_active, active)
                try:
                    time.sleep(delay)
                    return n * factor
                finally:
                    with lock:
                        active -= 1
            return task

        base = Workflow(Step("inc", lambda n: n + 1))
        flow = (
            base
            .parallel(
                {
                    "slow": make_task(0.06, 10),
                    "fast": make_task(0.01, 2),
                    "mid": make_task(0.02, 3),
                    "last": make_task(0.01, 4),
                },
                concurrency=2,
            )
            .branch(
                lambda d: d["slow"] > 0,
                lambda d: (list(d.keys()), sum(d.values())),
                lambda _: ([], 0),
            )
            .step(lambda pair: {"keys": pair[0], "total": pair[1]})
        )
        # Base workflow remains unchanged (immutable chaining)
        self.assertEqual(base.run(4), 5)
        result = flow.run(4)
        self.assertEqual(result["keys"], ["slow", "fast", "mid", "last"])
        self.assertEqual(result["total"], 5 * (10 + 2 + 3 + 4))
        self.assertLessEqual(max_active, 2)

    def test_parallel_failure_signals_siblings_skips_queued_and_preserves_first_cause(self):
        started_slow = threading.Event()
        events = []
        root_error = ClientError(502, "TOOL_FAILED")

        def slow_task(value, cancel_event):
            started_slow.set()
            # Cooperate with sibling failure cancellation
            if cancel_event.wait(timeout=2.0):
                events.append("cleaned")
                raise RuntimeError("secondary cleanup error")
            return "unreached"

        def failing_task(value):
            started_slow.wait(timeout=2.0)
            raise root_error

        def queued_task(value):
            events.append("queued")
            return value

        flow = (
            Workflow(Step("start", lambda x: x))
            .parallel(
                {"slow": slow_task, "failed": failing_task, "waiting": queued_task},
                concurrency=2,
            )
            .step(lambda _: events.append("next"))
        )
        with self.assertRaises(StepError) as caught:
            flow.run("input")
        self.assertEqual(caught.exception.step, "failed")
        self.assertIs(caught.exception.__cause__, root_error)
        self.assertEqual(events, ["cleaned"])

    def test_parallel_validation_rejects_invalid_specs_before_run(self):
        base = Workflow(Step("a", lambda x: x))
        for bad_concurrency in (0, -1, True, 1.5):
            with self.assertRaises(ValueError):
                base.parallel({"ok": lambda x: x}, concurrency=bad_concurrency)
        for bad_tasks in ({}, {" ": lambda x: x}, {"ok": "not-callable"}):
            with self.assertRaises(ValueError):
                base.parallel(bad_tasks)


class AsyncWorkflowTests(unittest.IsolatedAsyncioTestCase):
    async def test_step_branch_and_parallel_with_bounded_concurrency(self):
        active = 0
        max_active = 0
        gate = asyncio.Event()
        started = []

        async def task_a(n):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            started.append("a")
            try:
                await gate.wait()
                return n + 10
            finally:
                active -= 1

        async def task_b(n):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            started.append("b")
            try:
                await asyncio.sleep(0)
                return n + 20
            finally:
                active -= 1

        async def task_c(n):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            started.append("c")
            try:
                gate.set()
                return n + 30
            finally:
                active -= 1

        flow = (
            AsyncWorkflow()
            .step(lambda s: s.strip())
            .branch(
                lambda s: s == "go",
                lambda _: 5,
                lambda _: 0,
            )
            .parallel({"a": task_a, "b": task_b, "c": task_c}, concurrency=2)
            .step(lambda d: (list(d.keys()), d))
        )
        keys, out = await flow.run(" go ")
        self.assertEqual(keys, ["a", "b", "c"])
        self.assertEqual(out, {"a": 15, "b": 25, "c": 35})
        self.assertEqual(started, ["a", "b", "c"])
        self.assertLessEqual(max_active, 2)

    async def test_async_parallel_cancels_siblings_skips_queued_and_waits_for_cleanup(self):
        root_error = ClientError(502, "MODEL_UNAVAILABLE")
        events = []
        slow_started = asyncio.Event()

        async def slow(state):
            slow_started.set()
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(0)
                events.append("cleaned")
                raise RuntimeError("secondary")

        async def failing(state):
            await slow_started.wait()
            raise root_error

        async def queued(state):
            events.append("queued")
            return state

        flow = (
            AsyncWorkflow()
            .parallel({"slow": slow, "failed": failing, "waiting": queued}, concurrency=2)
            .step(lambda _: events.append("next"))
        )
        with self.assertRaises(StepError) as caught:
            await flow.run("x")
        self.assertEqual(caught.exception.step, "failed")
        self.assertIs(caught.exception.__cause__, root_error)
        self.assertEqual(events, ["cleaned"])

    async def test_async_outer_cancellation_and_predicate_cancellation(self):
        cleaned = asyncio.Event()
        entered = asyncio.Event()

        async def blocking(state):
            entered.set()
            try:
                await asyncio.sleep(10)
            finally:
                cleaned.set()

        flow = AsyncWorkflow().parallel({"wait": blocking, "other": lambda x: x})
        task = asyncio.create_task(flow.run(1))
        await entered.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(cleaned.is_set())

        # Final plain step cannot return a stale result after cancellation
        stopped = False

        def cancel_self(_):
            nonlocal stopped
            stopped = True
            return "stale"

        with self.assertRaises(asyncio.CancelledError):
            await AsyncWorkflow().step(cancel_self).run(1, cancelled=lambda: stopped)

    async def test_async_branch_validation_and_skip(self):
        # Optional on_false skips cleanly
        flow = AsyncWorkflow().branch(lambda n: n > 0, lambda n: n * 2)
        self.assertEqual(await flow.run(3), 6)
        self.assertEqual(await flow.run(-1), -1)

        # Non-boolean predicate raises StepError(TypeError) without running branches
        bad = AsyncWorkflow().branch(lambda _: "yes", self.fail, self.fail)
        with self.assertRaises(StepError) as caught:
            await bad.run(1)
        self.assertIsInstance(caught.exception.__cause__, TypeError)

        # Invalid parallel specs fail before execution
        for bad_c in (0, -2, False, 2.5):
            with self.assertRaises(ValueError):
                AsyncWorkflow().parallel({"a": lambda x: x}, concurrency=bad_c)
        for bad_tasks in ({}, {"": lambda x: x}, {"a": None}):
            with self.assertRaises(ValueError):
                AsyncWorkflow().parallel(bad_tasks)


if __name__ == "__main__":
    unittest.main()
