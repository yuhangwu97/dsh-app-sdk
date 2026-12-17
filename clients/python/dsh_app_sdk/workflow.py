"""Reusable local workflows (sync and async) over caller-defined state."""

from __future__ import annotations

import asyncio
import inspect
import threading
from collections.abc import Mapping
from concurrent.futures import CancelledError, ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Callable, Generic, TypeVar

State = TypeVar("State")


@dataclass(frozen=True)
class Step(Generic[State]):
    """Select run or otherwise via a pure predicate. Omit otherwise to skip."""

    name: str
    run: Callable[[State], Any]
    when: Callable[[State], Any] | None = None
    otherwise: Callable[[State], Any] | None = None


class StepError(Exception):
    """A failed step or parallel task. The original exception is available as __cause__."""

    def __init__(self, step: str):
        self.step = step
        super().__init__(f"Workflow failed at {step}")


def _accepts_cancel_event(fn: Callable[..., Any]) -> bool:
    """Return True if fn explicitly declares two required positional parameters."""
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return False
    required_pos = 0
    for param in sig.parameters.values():
        if param.kind in (
            inspect.Parameter.POSITIONAL_ONLY,
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
        ):
            if param.default is inspect.Parameter.empty:
                required_pos += 1
    return required_pos == 2


def _validate_step(step: Any, seen: set[str]) -> None:
    if (
        not isinstance(step, Step)
        or not isinstance(step.name, str)
        or not step.name.strip()
        or step.name in seen
        or not callable(step.run)
        or (step.when is not None and not callable(step.when))
        or (step.otherwise is not None and (step.when is None or not callable(step.otherwise)))
    ):
        raise ValueError("Expected unique named steps with valid callbacks")
    seen.add(step.name)


def _validate_parallel(
    tasks: Mapping[str, Callable[..., Any]],
    concurrency: int,
) -> tuple[tuple[str, Callable[..., Any], bool], ...]:
    if type(concurrency) is not int or concurrency < 1:
        raise ValueError("Expected concurrency to be a positive integer")
    if not isinstance(tasks, Mapping) or not tasks:
        raise ValueError("Expected a non-empty mapping of named task callables")
    entries: list[tuple[str, Callable[..., Any], bool]] = []
    for key, task in tasks.items():
        if not isinstance(key, str) or not key.strip() or not callable(task):
            raise ValueError("Expected non-empty string keys and callable tasks")
        entries.append((key, task, _accepts_cancel_event(task)))
    return tuple(entries)


def _next_name(base: str, used: set[str], explicit: str | None) -> str:
    if explicit is not None:
        if not isinstance(explicit, str) or not explicit.strip() or explicit in used:
            raise ValueError("Expected a unique non-empty step name")
        return explicit
    if base not in used:
        return base
    i = 2
    while f"{base}_{i}" in used:
        i += 1
    return f"{base}_{i}"


@dataclass(frozen=True)
class _ParallelStage:
    name: str
    entries: tuple[tuple[str, Callable[..., Any], bool], ...]
    concurrency: int


_Stage = Step[Any] | _ParallelStage


class Workflow(Generic[State]):
    """Execute named steps and parallel stages in order. No implicit persistence or retries."""

    def __init__(self, *steps: Step[State]):
        if not steps:
            raise ValueError("Expected at least one step")
        names: set[str] = set()
        for step in steps:
            _validate_step(step, names)
        self._stages: tuple[_Stage, ...] = tuple(steps)
        self._names: frozenset[str] = frozenset(names)

    @classmethod
    def _from_stages(cls, stages: tuple[_Stage, ...], names: frozenset[str]) -> Workflow[Any]:
        obj = cls.__new__(cls)
        obj._stages = stages
        obj._names = names
        return obj

    def step(
        self,
        next_step: Step[Any] | Callable[[Any], Any],
        *,
        name: str | None = None,
    ) -> Workflow[Any]:
        """Return a new Workflow with an additional sequential step."""
        used = set(self._names)
        if isinstance(next_step, Step):
            if name is not None:
                raise ValueError("Cannot override name when passing a Step instance")
            _validate_step(next_step, used)
            stage: _Stage = next_step
        else:
            if not callable(next_step):
                raise ValueError("Expected a callable or Step")
            step_name = _next_name(getattr(next_step, "__name__", "step") or "step", used, name)
            stage = Step(step_name, next_step)
            _validate_step(stage, used)
        return Workflow._from_stages(self._stages + (stage,), frozenset(used))

    def branch(
        self,
        when: Callable[[Any], bool],
        on_true: Callable[[Any], Any],
        on_false: Callable[[Any], Any] | None = None,
        *,
        name: str | None = None,
    ) -> Workflow[Any]:
        """Return a new Workflow with a conditional branch step."""
        used = set(self._names)
        step_name = _next_name("branch", used, name)
        stage = Step(step_name, on_true, when=when, otherwise=on_false)
        _validate_step(stage, used)
        return Workflow._from_stages(self._stages + (stage,), frozenset(used))

    def parallel(
        self,
        tasks: Mapping[str, Callable[..., Any]],
        concurrency: int = 4,
        *,
        name: str | None = None,
    ) -> Workflow[Any]:
        """Fan out named tasks over the current state with bounded concurrency."""
        entries = _validate_parallel(tasks, concurrency)
        used = set(self._names)
        stage_name = _next_name("parallel", used, name)
        used.add(stage_name)
        stage = _ParallelStage(stage_name, entries, concurrency)
        return Workflow._from_stages(self._stages + (stage,), frozenset(used))

    def run(self, initial: State, *, cancelled: Callable[[], bool] | None = None) -> Any:
        """Use fresh mutable state per run. Check cancellation between callbacks."""

        def check() -> None:
            if cancelled is not None and cancelled():
                raise CancelledError()

        state: Any = initial
        check()
        for stage in self._stages:
            if isinstance(stage, _ParallelStage):
                state = _run_parallel_sync(stage, state, cancelled)
                check()
                continue
            try:
                execute = stage.run
                if stage.when is not None:
                    selected = stage.when(state)
                    check()
                    if type(selected) is not bool:
                        raise TypeError("Expected a boolean predicate")
                    if not selected:
                        if stage.otherwise is None:
                            continue
                        execute = stage.otherwise
                state = execute(state)
            except CancelledError:
                raise
            except Exception as exc:
                raise StepError(stage.name) from exc
            check()
        return state


def _run_parallel_sync(
    stage: _ParallelStage,
    state: Any,
    cancelled: Callable[[], bool] | None,
) -> dict[str, Any]:
    entries = stage.entries
    results: list[Any] = [None] * len(entries)
    cancel_event = threading.Event()
    cursor_lock = threading.Lock()
    error_lock = threading.Lock()
    cursor = 0
    first_error: BaseException | None = None
    first_task_name: str | None = None
    caller_cancelled = False

    def is_stopped() -> bool:
        nonlocal caller_cancelled
        if cancel_event.is_set():
            return True
        if cancelled is not None and cancelled():
            caller_cancelled = True
            cancel_event.set()
            return True
        return False

    def worker() -> None:
        nonlocal cursor, first_error, first_task_name
        while not is_stopped():
            with cursor_lock:
                if cursor >= len(entries):
                    return
                idx = cursor
                cursor += 1
            task_name, task_fn, accepts_event = entries[idx]
            if is_stopped():
                return
            try:
                if accepts_event:
                    results[idx] = task_fn(state, cancel_event)
                else:
                    results[idx] = task_fn(state)
            except BaseException as exc:
                with error_lock:
                    if first_error is None:
                        first_error = exc
                        first_task_name = task_name
                cancel_event.set()
                return

    worker_count = min(stage.concurrency, len(entries))
    with ThreadPoolExecutor(max_workers=worker_count) as pool:
        futures = [pool.submit(worker) for _ in range(worker_count)]
        for fut in futures:
            fut.result()

    if first_error is not None:
        if isinstance(first_error, CancelledError):
            raise first_error
        if isinstance(first_error, Exception):
            raise StepError(first_task_name or stage.name) from first_error
        raise first_error
    if caller_cancelled or (cancelled is not None and cancelled()):
        raise CancelledError()
    return {entries[i][0]: results[i] for i in range(len(entries))}


class _CallerCancelled(Exception):
    """Internal sentinel to trigger immediate sibling cancellation in asyncio.wait."""


class AsyncWorkflow(Generic[State]):
    """Composable async workflow supporting step, branch, and bounded parallel execution."""

    def __init__(self, *steps: Step[State]):
        names: set[str] = set()
        for step in steps:
            _validate_step(step, names)
        self._stages: tuple[_Stage, ...] = tuple(steps)
        self._names: frozenset[str] = frozenset(names)

    @classmethod
    def _from_stages(cls, stages: tuple[_Stage, ...], names: frozenset[str]) -> AsyncWorkflow[Any]:
        obj = cls.__new__(cls)
        obj._stages = stages
        obj._names = names
        return obj

    def step(
        self,
        next_step: Step[Any] | Callable[[Any], Any],
        *,
        name: str | None = None,
    ) -> AsyncWorkflow[Any]:
        """Return a new AsyncWorkflow with an additional sequential sync/async step."""
        used = set(self._names)
        if isinstance(next_step, Step):
            if name is not None:
                raise ValueError("Cannot override name when passing a Step instance")
            _validate_step(next_step, used)
            stage: _Stage = next_step
        else:
            if not callable(next_step):
                raise ValueError("Expected a callable or Step")
            step_name = _next_name(getattr(next_step, "__name__", "step") or "step", used, name)
            stage = Step(step_name, next_step)
            _validate_step(stage, used)
        return AsyncWorkflow._from_stages(self._stages + (stage,), frozenset(used))

    def branch(
        self,
        when: Callable[[Any], Any],
        on_true: Callable[[Any], Any],
        on_false: Callable[[Any], Any] | None = None,
        *,
        name: str | None = None,
    ) -> AsyncWorkflow[Any]:
        """Return a new AsyncWorkflow with a conditional sync/async branch."""
        used = set(self._names)
        step_name = _next_name("branch", used, name)
        stage = Step(step_name, on_true, when=when, otherwise=on_false)
        _validate_step(stage, used)
        return AsyncWorkflow._from_stages(self._stages + (stage,), frozenset(used))

    def parallel(
        self,
        tasks: Mapping[str, Callable[..., Any]],
        concurrency: int = 4,
        *,
        name: str | None = None,
    ) -> AsyncWorkflow[Any]:
        """Fan out named sync/async tasks with asyncio.Semaphore + task-group cancellation."""
        entries = _validate_parallel(tasks, concurrency)
        used = set(self._names)
        stage_name = _next_name("parallel", used, name)
        used.add(stage_name)
        stage = _ParallelStage(stage_name, entries, concurrency)
        return AsyncWorkflow._from_stages(self._stages + (stage,), frozenset(used))

    async def run(self, initial: State, *, cancelled: Callable[[], bool] | None = None) -> Any:
        """Execute stages asynchronously. Checks cancellation before and after each stage."""

        def check() -> None:
            if cancelled is not None and cancelled():
                raise asyncio.CancelledError()

        state: Any = initial
        check()
        for stage in self._stages:
            if isinstance(stage, _ParallelStage):
                state = await _run_parallel_async(stage, state, cancelled)
                check()
                continue
            try:
                execute = stage.run
                if stage.when is not None:
                    selected = stage.when(state)
                    if inspect.isawaitable(selected):
                        selected = await selected
                    check()
                    if type(selected) is not bool:
                        raise TypeError("Expected a boolean predicate")
                    if not selected:
                        if stage.otherwise is None:
                            continue
                        execute = stage.otherwise
                result = execute(state)
                if inspect.isawaitable(result):
                    result = await result
                state = result
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                raise StepError(stage.name) from exc
            check()
        return state


async def _run_parallel_async(
    stage: _ParallelStage,
    state: Any,
    cancelled: Callable[[], bool] | None,
) -> dict[str, Any]:
    entries = stage.entries
    sem = asyncio.Semaphore(stage.concurrency)
    cancel_event = asyncio.Event()
    results: list[Any] = [None] * len(entries)
    first_error: BaseException | None = None
    first_task_name: str | None = None

    def is_caller_cancelled() -> bool:
        return cancelled is not None and cancelled()

    async def run_one(
        idx: int,
        task_name: str,
        task_fn: Callable[..., Any],
        accepts_event: bool,
    ) -> None:
        nonlocal first_error, first_task_name
        async with sem:
            if cancel_event.is_set():
                return
            if is_caller_cancelled():
                if first_error is None:
                    first_error = _CallerCancelled()
                    first_task_name = task_name
                cancel_event.set()
                raise _CallerCancelled()
            try:
                res = task_fn(state, cancel_event) if accepts_event else task_fn(state)
                if inspect.isawaitable(res):
                    res = await res
                results[idx] = res
            except asyncio.CancelledError:
                raise
            except BaseException as exc:
                if first_error is None:
                    first_error = exc
                    first_task_name = task_name
                cancel_event.set()
                raise

    all_tasks = [
        asyncio.create_task(run_one(i, task_name, task_fn, accepts_event))
        for i, (task_name, task_fn, accepts_event) in enumerate(entries)
    ]

    try:
        done, pending = await asyncio.wait(all_tasks, return_when=asyncio.FIRST_EXCEPTION)
        if pending:
            cancel_event.set()
            for task in pending:
                task.cancel()
        await asyncio.gather(*all_tasks, return_exceptions=True)
    except asyncio.CancelledError:
        cancel_event.set()
        for task in all_tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*all_tasks, return_exceptions=True)
        raise

    if first_error is not None:
        if isinstance(first_error, _CallerCancelled):
            raise asyncio.CancelledError()
        if isinstance(first_error, Exception):
            raise StepError(first_task_name or stage.name) from first_error
        raise first_error
    if is_caller_cancelled() or any(t.cancelled() for t in all_tasks):
        raise asyncio.CancelledError()
    return {entries[i][0]: results[i] for i in range(len(entries))}
