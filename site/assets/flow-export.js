// These clients pass data to the same SDK graph through stdin, without a shell.
// The edited graph is serialized by flow-core and never interpolated in a client.
const go = String.raw`package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

type Output struct {
	Results map[string]string
	Trace   []json.RawMessage
}

// RunWorkflow accepts a project directory and optional input. Nil uses the saved input.
func RunWorkflow(ctx context.Context, project string, input *string) (Output, error) {
	var result Output
	cmd := exec.CommandContext(ctx, "node", "app.mjs")
	cmd.Dir = project
	cmd.Stderr = os.Stderr
	if input != nil {
		cmd.Args = append(cmd.Args, "--stdin")
		cmd.Stdin = strings.NewReader(*input)
	}
	data, err := cmd.Output()
	if err != nil {
		return result, err
	}
	err = json.Unmarshal(data, &result)
	return result, err
}

func main() {
	var input *string
	if len(os.Args) > 2 {
		fmt.Fprintln(os.Stderr, "Usage: go run main.go [input]")
		os.Exit(2)
	}
	if len(os.Args) == 2 {
		input = &os.Args[1]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	result, err := RunWorkflow(ctx, ".", input)
	cancel()
	if err == nil {
		out := json.NewEncoder(os.Stdout)
		out.SetIndent("", "  ")
		err = out.Encode(map[string]any{"results": result.Results, "trace": result.Trace})
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
`

const python = String.raw`"""Python 3.10+ client for the local DSH workflow."""

import json
import subprocess
import sys
from pathlib import Path


def run_workflow(text: str | None = None) -> dict:
    """Return results and trace, using the saved input when text is None."""
    command = ["node", "app.mjs"]
    if text is not None:
        command.append("--stdin")
    result = subprocess.run(
        command,
        cwd=Path(__file__).resolve().parent,
        input=text,
        encoding="utf-8",
        stdout=subprocess.PIPE,
        timeout=90,
        check=True,
    )
    return json.loads(result.stdout)


if __name__ == "__main__":
    if len(sys.argv) > 2:
        raise SystemExit("Usage: python3 main.py [input]")
    data = run_workflow(sys.argv[1] if len(sys.argv) == 2 else None)
    sys.stdout.buffer.write((json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode())
`

const java = String.raw`import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

// JDK 17+. The return value is UTF-8 JSON containing results and trace.
public final class Main {
    public static String runWorkflow(Path project, String input) throws Exception {
        ProcessBuilder command = new ProcessBuilder("node", "app.mjs");
        if (input != null) command.command().add("--stdin");
        Process worker = command.directory(project.toFile())
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        var timer = Executors.newSingleThreadScheduledExecutor();
        try {
            timer.schedule(() -> worker.destroyForcibly(), 90, TimeUnit.SECONDS);
            try (var stdin = worker.getOutputStream()) {
                if (input != null) stdin.write(input.getBytes(StandardCharsets.UTF_8));
            }
            byte[] result = worker.getInputStream().readAllBytes();
            if (worker.waitFor() != 0) throw new IOException("Workflow failed");
            return new String(result, StandardCharsets.UTF_8);
        } finally {
            timer.shutdownNow();
            if (worker.isAlive()) worker.destroyForcibly();
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length > 1) throw new IllegalArgumentException("Usage: java Main.java [input]");
        String result = runWorkflow(Path.of("."), args.length == 1 ? args[0] : null);
        System.out.write(result.getBytes(StandardCharsets.UTF_8));
        System.out.flush();
    }
}
`

export const targets = {
  node: { label: 'Node.js', file: 'app.mjs', command: 'node app.mjs', requires: 'Node.js 24.9+' },
  go: {
    label: 'Go',
    file: 'main.go',
    command: 'go run main.go',
    requires: 'Go 1.20+ · Node.js 24.9+',
    code: go,
  },
  python: {
    label: 'Python',
    file: 'main.py',
    command: 'python3 main.py',
    requires: 'Python 3.10+ · Node.js 24.9+',
    code: python,
  },
  java: {
    label: 'Java',
    file: 'Main.java',
    command: 'java Main.java',
    requires: 'JDK 17+ · Node.js 24.9+',
    code: java,
  },
}

export function workflowProject(graph, target, exportCode, t) {
  if (!Object.hasOwn(targets, target)) throw Error('target')
  const { label, file, command, requires, code } = targets[target]
  const name = 'dsh-workflow' + (target === 'node' ? '' : '-' + target)
  const block = (example) => '```sh\n' + example + '\n```'
  const readme =
    [
      '# DSH Workflow · ' + label,
      requires + ' · npm',
      t(
        '在解压后的项目根目录运行。首次启动会联网安装锁定的依赖并执行当前示例。无需启动网关或提供模型密钥。',
        'From the extracted project directory, install locked dependencies and run the example. First run requires network access. No gateway or model credentials required.',
      ),
      block('npm run quickstart'),
      t(
        '也可分步执行。安装完成后无需重新安装即可更换输入。所有语言都在本机通过 app.mjs 调用同一套 DSH App SDK。',
        'Alternatively, install and run separately. Change the input without reinstalling. Every client uses the same local DSH App SDK workflow in app.mjs.',
      ),
      block('npm ci --ignore-scripts\nnpm start'),
      t(
        '直接运行入口文件，不传参数时使用保存的输入。可传一个 1 至 256 个字符的非空单行文本。输出 JSON 包含各节点 results 和执行轨迹 trace。',
        'Run the entry point directly to use the saved input or pass one nonblank line of up to 256 characters. The JSON response includes results by step and a trace.',
      ),
      block(command + '\n' + command + t(' "换货"', ' "exchange"')),
      t(
        'workflow.json 是编排器的可编辑快照。通过网页载入并修改后请重新导出项目。改动快照不会改变已生成的 app.mjs。使用示例数据，避免将凭据或客户数据写入导出文件。',
        'Open workflow.json in the builder to edit the graph, then export the project again. Editing the snapshot does not change the generated app.mjs. Keep credentials and customer data out of the files.',
      ),
    ].join('\n\n') + '\n'
  const files = {
    ...(code ? { [file]: code } : {}),
    'app.mjs': exportCode(graph),
    'workflow.json': JSON.stringify(graph, null, 2) + '\n',
    ...(target === 'go' ? { 'go.mod': 'module example.com/dsh-workflow\n\ngo 1.20\n' } : {}),
    'README.md': readme,
    '.gitignore': 'node_modules/\n.env*\n*.class\n__pycache__/\n',
  }
  return {
    files,
    name,
    entry: file,
    scripts: { prequickstart: 'npm ci --ignore-scripts', quickstart: command, start: command },
  }
}
