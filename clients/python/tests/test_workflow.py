import threading
import unittest
from concurrent.futures import CancelledError

from dsh_app_sdk import ClientError, Step, StepError, Workflow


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
