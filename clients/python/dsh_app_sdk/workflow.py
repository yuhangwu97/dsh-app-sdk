"""Reusable local workflows over caller-defined state."""

from __future__ import annotations

from concurrent.futures import CancelledError
from dataclasses import dataclass
from typing import Callable, Generic, TypeVar

State = TypeVar("State")


@dataclass(frozen=True)
class Step(Generic[State]):
    """Select run or otherwise via a pure predicate. Omit otherwise to skip."""

    name: str
    run: Callable[[State], State]
    when: Callable[[State], bool] | None = None
    otherwise: Callable[[State], State] | None = None


class StepError(Exception):
    """A failed step. The original exception is available as __cause__."""

    def __init__(self, step: str):
        self.step = step
        super().__init__(f"Workflow failed at {step}")


class Workflow(Generic[State]):
    """Execute named steps in order. No implicit persistence, rollback or retries."""

    def __init__(self, *steps: Step[State]):
        if not steps:
            raise ValueError("Expected at least one step")
        names: set[str] = set()
        for step in steps:
            if (
                not isinstance(step, Step)
                or not isinstance(step.name, str)
                or not step.name.strip()
                or step.name in names
                or not callable(step.run)
                or (step.when is not None and not callable(step.when))
                or (step.otherwise is not None and (step.when is None or not callable(step.otherwise)))
            ):
                raise ValueError("Expected unique named steps with valid callbacks")
            names.add(step.name)
        self._steps = steps

    def run(self, initial: State, *, cancelled: Callable[[], bool] | None = None) -> State:
        """Use fresh mutable state per run. Check cancellation between callbacks."""
        def check() -> None:
            if cancelled is not None and cancelled():
                raise CancelledError()

        state = initial
        check()
        for step in self._steps:
            try:
                execute = step.run
                if step.when is not None:
                    selected = step.when(state)
                    check()
                    if type(selected) is not bool:
                        raise TypeError("Expected a boolean predicate")
                    if not selected:
                        if step.otherwise is None:
                            continue
                        execute = step.otherwise
                state = execute(state)
            except CancelledError:
                raise
            except Exception as exc:
                raise StepError(step.name) from exc
            check()
        return state
