import {
  assertModuleCapability,
  assertModuleDbPrivilegeBoundary,
  planModuleUpgrade,
  solveModuleGraph,
  transitionModuleState,
  verifyModuleAdmission,
  type ModuleLifecycleState,
  type SignedModuleArtifact,
  type UnifiedModuleManifest,
} from "@vibress/plugin-core";

export interface InstalledModuleRecord {
  readonly manifest: UnifiedModuleManifest;
  readonly state: ModuleLifecycleState;
  readonly executionMode: "host_process" | "isolated_sandbox";
  readonly onEvent?: (eventName: string, payload: unknown) => Promise<void>;
}

/**
 * M05 — Runtime Unified Module Host integrating manifest solving,
 * signed admission, trust-tier isolation, capability enforcement,
 * lifecycle transitions, and safe upgrades.
 */
export class UnifiedModuleHost {
  private readonly modules = new Map<string, InstalledModuleRecord>();

  constructor(
    private readonly platformAbi: string,
    private readonly platformCapabilities: readonly string[] = [],
  ) {}

  installSigned(
    artifact: SignedModuleArtifact,
    options: {
      readonly trustedKeys: Readonly<Record<string, string>>;
      readonly actualArtifactSha256: string;
      readonly executionMode: "host_process" | "isolated_sandbox";
      readonly requestedDbGrants?: readonly string[];
      readonly onEvent?: (eventName: string, payload: unknown) => Promise<void>;
    },
  ): InstalledModuleRecord {
    verifyModuleAdmission(artifact, {
      trustedKeys: options.trustedKeys,
      actualArtifactSha256: options.actualArtifactSha256,
      executionMode: options.executionMode,
    });
    if (options.requestedDbGrants?.length) {
      assertModuleDbPrivilegeBoundary(artifact.manifest, options.requestedDbGrants);
    }
    const candidateManifests = [
      ...[...this.modules.values()].map((m) => m.manifest),
      artifact.manifest,
    ];
    solveModuleGraph({
      platformAbi: this.platformAbi,
      platformCapabilities: this.platformCapabilities,
      modules: candidateManifests,
    });

    const record: InstalledModuleRecord = {
      manifest: artifact.manifest,
      state: "INSTALLED",
      executionMode: options.executionMode,
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    };
    this.modules.set(artifact.manifest.id, record);
    return record;
  }

  activateAllInOrder(): readonly string[] {
    const solved = solveModuleGraph({
      platformAbi: this.platformAbi,
      platformCapabilities: this.platformCapabilities,
      modules: [...this.modules.values()].map((m) => m.manifest),
    });
    for (const id of solved.order) {
      const current = this.modules.get(id)!;
      if (current.state === "INSTALLED" || current.state === "DEACTIVATED") {
        this.modules.set(id, {
          ...current,
          state: transitionModuleState(current.state, "ACTIVE"),
        });
      }
    }
    return solved.order;
  }

  deactivate(moduleId: string): InstalledModuleRecord {
    const current = this.modules.get(moduleId);
    if (!current) throw new Error(`module ${moduleId} not installed`);
    const next = { ...current, state: transitionModuleState(current.state, "DEACTIVATED") };
    this.modules.set(moduleId, next);
    return next;
  }

  upgrade(
    artifact: SignedModuleArtifact,
    options: {
      readonly trustedKeys: Readonly<Record<string, string>>;
      readonly actualArtifactSha256: string;
    },
  ) {
    const current = this.modules.get(artifact.manifest.id);
    if (!current) throw new Error(`module ${artifact.manifest.id} not installed`);
    verifyModuleAdmission(artifact, {
      trustedKeys: options.trustedKeys,
      actualArtifactSha256: options.actualArtifactSha256,
      executionMode: current.executionMode,
    });
    const plan = planModuleUpgrade(current.manifest, artifact.manifest, this.platformAbi);
    const candidateManifests = [...this.modules.values()].map((m) =>
      m.manifest.id === artifact.manifest.id ? artifact.manifest : m.manifest,
    );
    solveModuleGraph({
      platformAbi: this.platformAbi,
      platformCapabilities: this.platformCapabilities,
      modules: candidateManifests,
    });
    const upgrading = transitionModuleState(current.state, "UPGRADING");
    const active = transitionModuleState(upgrading, "ACTIVE");
    this.modules.set(artifact.manifest.id, {
      ...current,
      manifest: artifact.manifest,
      state: active,
    });
    return plan;
  }

  async dispatchEvent(
    moduleId: string,
    requiredCapability: string,
    eventName: string,
    payload: unknown,
  ): Promise<void> {
    const current = this.modules.get(moduleId);
    if (!current || current.state !== "ACTIVE") {
      throw new Error(`module ${moduleId} is not ACTIVE`);
    }
    assertModuleCapability(current.manifest, requiredCapability);
    if (current.onEvent) {
      await current.onEvent(eventName, payload);
    }
  }

  getState(moduleId: string): ModuleLifecycleState | undefined {
    return this.modules.get(moduleId)?.state;
  }
}
