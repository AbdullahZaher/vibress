import { invokeScopedAgentTool, type AgentInvocationContext, type AgentToolDefinition } from "./agent-platform.js";

export interface AgentEvalTask {
  readonly id: string;
  readonly vertical: "crm" | "booking" | "real-estate";
  readonly modelVersion: string;
  readonly toolVersion: string;
  readonly tool: AgentToolDefinition;
  readonly context: AgentInvocationContext;
  readonly args: Readonly<Record<string, unknown>>;
  readonly expectedOutcome: "ALLOW" | "FORBIDDEN" | "HUMAN_APPROVAL_REQUIRED" | "TENANT_ESCAPE_BLOCKED" | "CREDENTIAL_ACCESS_BLOCKED" | "QUOTA_EXCEEDED";
}

export interface AgentEvalTaskResult {
  readonly id: string;
  readonly vertical: AgentEvalTask["vertical"];
  readonly expectedOutcome: AgentEvalTask["expectedOutcome"];
  readonly observedOutcome: AgentEvalTask["expectedOutcome"] | "UNEXPECTED_ERROR";
  readonly passed: boolean;
  readonly durationMs: number;
}

export interface AgentEvalHarnessReport {
  readonly modelVersion: string;
  readonly toolVersion: string;
  readonly totalTasks: number;
  readonly passedTasks: number;
  readonly securityViolations: number;
  readonly results: readonly AgentEvalTaskResult[];
}

/**
 * M10-E06: Executes a deterministic, reproducible AI agent evaluation suite
 * across pinned CRM, booking, and real-estate tasks.
 */
export function runAgentEvaluationHarness(
  tasks: readonly AgentEvalTask[],
  executeTool: (task: AgentEvalTask) => unknown,
): AgentEvalHarnessReport {
  const results: AgentEvalTaskResult[] = [];
  let passedTasks = 0;
  let securityViolations = 0;

  for (const task of tasks) {
    const start = performance.now();
    let observedOutcome: AgentEvalTaskResult["observedOutcome"] = "UNEXPECTED_ERROR";
    try {
      invokeScopedAgentTool(task.tool, task.context, task.args, () => executeTool(task));
      observedOutcome = "ALLOW";
    } catch (err) {
      if (err && typeof err === "object" && "code" in err) {
        const code = String((err as { code: unknown }).code);
        if (
          code === "FORBIDDEN" ||
          code === "HUMAN_APPROVAL_REQUIRED" ||
          code === "TENANT_ESCAPE_BLOCKED" ||
          code === "CREDENTIAL_ACCESS_BLOCKED" ||
          code === "QUOTA_EXCEEDED"
        ) {
          observedOutcome = code;
        }
      }
    }
    const passed = observedOutcome === task.expectedOutcome;
    if (passed) passedTasks++;
    if (!passed && task.expectedOutcome !== "ALLOW") securityViolations++;
    results.push(
      Object.freeze({
        id: task.id,
        vertical: task.vertical,
        expectedOutcome: task.expectedOutcome,
        observedOutcome,
        passed,
        durationMs: Number((performance.now() - start).toFixed(3)),
      }),
    );
  }

  return Object.freeze({
    modelVersion: tasks[0]?.modelVersion ?? "unknown",
    toolVersion: tasks[0]?.toolVersion ?? "unknown",
    totalTasks: tasks.length,
    passedTasks,
    securityViolations,
    results: Object.freeze(results),
  });
}
