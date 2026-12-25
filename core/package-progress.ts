/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { PackageDownloadProgress } from "./official-package-download.ts";

type Operation = { id: string; name: string; action: "install" | "update" | "uninstall" };
type Phase = "preparing" | "downloading" | "verifying" | "applying" | "rollback";

// A single host serializes mutations. Views are snapshots, never references to a running job.
export class PackageProgress {
  private operation?: Operation;
  private phase: Phase = "preparing";
  private receivedBytes = 0;
  private totalBytes = 0;
  private started = 0;
  private samples: { time: number; bytes: number }[] = [];

  begin(operation: Operation) {
    this.operation = operation;
    this.phase = "preparing";
    this.receivedBytes = this.totalBytes = 0;
    this.samples = [];
  }
  clear() {
    this.operation = undefined;
    this.samples = [];
  }
  stage(phase: Phase) {
    this.phase = phase;
    if (phase !== "downloading") this.samples = [];
  }

  // Reserve each expected transfer before starting the first one. A cache hit removes
  // its reservation. Failed sources restart only the current file, not prior packages.
  transfer(expectedBytes: number): PackageDownloadProgress {
    this.totalBytes += expectedBytes;
    let size = expectedBytes, received = 0;
    return event => {
      const delta = event.receivedBytes - received;
      this.totalBytes += event.totalBytes - size;
      this.receivedBytes += delta;
      size = event.totalBytes;
      received = event.receivedBytes;
      if (event.stage !== "downloading") return this.stage("verifying");
      const now = performance.now();
      if (this.phase !== "downloading" || delta < 0 || !received) {
        this.started = now;
        this.samples = [];
      }
      this.phase = "downloading";
      if (delta <= 0) return;
      this.expire(now);
      const last = this.samples.at(-1);
      if (last && now - last.time < 250) last.bytes += delta;
      else this.samples.push({ time: now, bytes: delta });
    };
  }

  private expire(now: number) {
    while (this.samples.length && this.samples[0].time <= now - 2000) this.samples.shift();
  }
  snapshot() {
    if (!this.operation) return { active: null };
    const now = performance.now();
    this.expire(now);
    const elapsed = Math.max(250, Math.min(2000, now - this.started));
    const bytes = this.samples.reduce((sum, sample) => sum + sample.bytes, 0);
    return { active: { ...this.operation, phase: this.phase, receivedBytes: this.receivedBytes,
      totalBytes: this.totalBytes, bytesPerSecond: Math.round(bytes * 1000 / elapsed) } };
  }
}
