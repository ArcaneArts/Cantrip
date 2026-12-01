import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

export async function discoveryParallelImportCases({
  attachedInput,
  counts,
  handle,
  nameProtection,
  read,
  setHandler,
  until,
  visit,
}) {
  const workspaceId = randomUUID();
  const discovery = `/api/workspaces/${workspaceId}/repository-discovery`;
  const github = {
    repositoryId: handle(76),
    nameWithOwner: handle(77),
    url: handle(78),
  };
  const candidates = Array.from({ length: 6 }, (_, index) => ({
    path: handle(80 + index),
    displayPath: handle(90 + index),
    originUrl: index < 2 ? handle(79) : null,
    github: index < 2 ? github : null,
    repositoryFingerprint: createHash("sha256")
      .update(`${workspaceId}:${index}`)
      .digest("hex"),
    classification: index < 2 ? "github-accessible" : "local-git",
    diagnosticCode: null,
  }));
  const started = new Set();
  const gate = Promise.withResolvers();
  let active = 0;
  let peak = 0;
  setHandler(async (command) => {
    if (command.type === "repository.operation") {
      return {
        operationId: command.operationId,
        protectedResponse: nameProtection.protectedLabel,
        workspaceRootAttachment: {
          rootPathHandle: handle(70),
          displayHandle: handle(71),
        },
      };
    }
    if (command.type === "workspace.repositories.discover") {
      return {
        jobId: command.jobId,
        attempt: command.attempt,
        counts: counts(candidates.length),
        diagnosticCode: null,
        truncated: false,
        candidates,
      };
    }
    assert.equal(command.type, "workspace.repository-import.validate");
    assert.ok(!started.has(command.candidateId), "one claim per candidate");
    started.add(command.candidateId);
    active++;
    peak = Math.max(peak, active);
    try {
      await gate.promise;
      const item = candidates.find(
        (item) =>
          item.repositoryFingerprint === command.expectedRepositoryFingerprint,
      );
      assert.ok(item);
      return {
        ...item,
        candidateId: command.candidateId,
        attempt: command.attempt,
        branch: "main",
        head: null,
      };
    } finally {
      active--;
    }
  });
  try {
    const input = attachedInput(workspaceId);
    await visit("parallel attach", "POST", "/api/workspaces/attached", {
      status: 201,
      json: { ...input, operationId: randomUUID() },
    });
    const scan = await until(
      () => read(discovery),
      (data) => assert.equal(data.job.state, "succeeded"),
    );
    const selected = scan.candidates.map((candidate) => ({
      candidateId: candidate.id,
      projectId: randomUUID(),
      nameProtection,
      repositoryBlindIndex: candidate.github
        ? Buffer.alloc(32, 5).toString("base64url")
        : null,
    }));
    const queued = await visit(
      "parallel queue",
      "POST",
      `/api/workspaces/${workspaceId}/repository-imports`,
      {
        status: 202,
        json: {
          expectedStateRevision: scan.job.stateRevision,
          candidates: selected,
        },
      },
    );
    assert.ok(
      queued.candidates.every(
        (candidate) => candidate.importState === "queued",
      ),
    );
    await until(
      () => read(discovery),
      (data) => {
        assert.equal(started.size, 4);
        assert.equal(
          data.candidates.filter((item) => item.importState === "importing")
            .length,
          4,
        );
      },
    );
    gate.resolve();
    const complete = await until(
      () => read(discovery),
      (data) => {
        assert.equal(
          data.candidates.filter((item) => item.importState === "imported")
            .length,
          5,
        );
        assert.equal(
          data.candidates.filter((item) => item.importState === "skipped")
            .length,
          1,
        );
      },
    );
    const duplicates = complete.candidates.filter(
      (candidate) => candidate.github,
    );
    assert.equal(duplicates.length, 2);
    assert.equal(duplicates[0].projectId, duplicates[1].projectId);
    assert.equal(complete.job.stateRevision, queued.job.stateRevision + 12);
    assert.equal(started.size, 6);
    assert.equal(peak, 4);
    return { concurrentValidations: peak, imported: 5, duplicateSkipped: 1 };
  } finally {
    gate.resolve();
    setHandler(undefined);
  }
}
