package example;

import io.github.yuhangwu97.dshapp.DshClient;
import io.github.yuhangwu97.dshapp.DshGateway;
import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.builder.SpringApplicationBuilder;

import java.util.List;

@SpringBootApplication
public class SupportApplication implements CommandLineRunner {
    private final DshGateway gateway;

    public SupportApplication(DshGateway gateway) {
        this.gateway = gateway;
    }

    public static void main(String[] args) {
        String url = System.getenv().getOrDefault("DSH_APP_URL", "http://127.0.0.1:8787");
        try (var context = new SpringApplicationBuilder(SupportApplication.class)
                .web(WebApplicationType.NONE).properties("dsh.gateway.base-url=" + url).run(args)) {
            // Closing the context after the runner completes also shuts down any application beans.
        }
    }

    @Override
    public void run(String... args) {
        // Public synthetic data only. A service should supply a verified session per caller.
        var client = gateway.session("demo-session");
        var order = client.run("Check order A41");
        var policy = client.search("returns", 1).get(0);
        var answer = client.ask("returns", "How long can I return an order?");
        var team = client.team("Check order A41");
        client.chat("java-support", "Remember order A41");
        var followUp = client.chat("java-support", "When was it delivered?");
        if (!order.receipts().contains("lookup_order") || !answer.answer().contains("7 days")
                || !answer.citations().contains(new DshClient.Citation(policy.id(), policy.revision()))
                || !team.receipts().contains("delegate") || !team.text().equals(followUp.text())) {
            throw new IllegalStateException("Unexpected demo result");
        }
        System.out.println("PASS Java run, search, cited ask, team and two chat turns");

        if ("true".equals(System.getenv("DSH_DEMO_EDIT"))) {
            var editor = gateway.session("demo-editor");
            var changes = List.of(DshClient.Change.create("java-demo", "JavaDemoPolicy is active."));
            if (editor.sync(changes, true).created() != 1) {
                throw new IllegalStateException("Start with a fresh demo gateway");
            }
            var result = editor.sync(changes, false).results().get(0);
            try {
                if (!editor.search("JavaDemoPolicy", 1).get(0).revision().equals(result.revision())) {
                    throw new IllegalStateException("Created revision is not searchable");
                }
            } finally {
                editor.sync(List.of(DshClient.Change.remove(result.id(), result.revision())), false);
            }
            System.out.println("PASS Java sync preview, creation, retrieval and removal");
        }
    }
}
