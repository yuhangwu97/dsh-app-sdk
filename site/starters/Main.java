import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

// JDK 17+. UTF-8 JSON in and out, no HTTP service or external Java libraries.
public final class Main {
    public static String tools() throws Exception {
        return request(null, "tools");
    }

    public static String call(String name, String argumentsJson) throws Exception {
        return request(argumentsJson, "call", name, "-");
    }

    private static String request(String input, String... params) throws Exception {
        var command = new ArrayList<>(List.of("node", "app.mjs"));
        command.addAll(List.of(params));
        var process = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        var timeout = java.util.concurrent.Executors.newSingleThreadScheduledExecutor();
        try {
            timeout.schedule(() -> process.destroyForcibly(), 90, TimeUnit.SECONDS);
            try (var stdin = process.getOutputStream()) {
                if (input != null) stdin.write(input.getBytes(StandardCharsets.UTF_8));
            }
            byte[] output = process.getInputStream().readAllBytes();
            if (process.waitFor() != 0) throw new IOException("DSH request failed");
            return new String(output, StandardCharsets.UTF_8);
        } finally {
            timeout.shutdownNow();
            if (process.isAlive()) process.destroyForcibly();
        }
    }

    public static void main(String[] args) throws Exception {
        String result;
        if (args.length == 0 || (args.length == 1 && args[0].equals("tools"))) {
            result = tools();
        } else if ((args.length == 2 || (args.length == 3 && args[2].equals("args.json")))
                && args[0].equals("call")) {
            result = call(args[1], Files.readString(Path.of("args.json")));
        } else {
            throw new IllegalArgumentException("Use tools or call TOOL args.json");
        }
        System.out.write(result.getBytes(StandardCharsets.UTF_8));
        System.out.flush();
    }
}
