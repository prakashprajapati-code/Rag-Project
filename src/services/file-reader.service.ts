/**
 * File Reader Service
 *
 * Reads files from an indexed project with line-range slicing, enforcing that
 * resolved paths (including symlinks) stay inside the project root.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { ProjectResolver } from "./project-resolver.service";

export interface ReadFileOptions {
  repoId?: string;
  filePath: string;
  lineStart?: number;
  lineEnd?: number;
}

export interface ReadFileResult {
  repoId: string;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  totalLines: number;
  content: string;
  lineCount: number;
  truncated: boolean;
}

const MAX_LINES = 500;

export class FileReaderService {
  private resolver: ProjectResolver;

  constructor(resolver: ProjectResolver = new ProjectResolver()) {
    this.resolver = resolver;
  }

  read(options: ReadFileOptions): ReadFileResult {
    const { filePath, lineStart, lineEnd } = options;
    if (!filePath) {
      throw new Error("Missing 'filePath'");
    }
    if (filePath.includes("\0")) {
      throw new Error("Invalid filePath");
    }
    if (path.isAbsolute(filePath)) {
      throw new Error("filePath must be relative to project root");
    }
    if (
      lineStart !== undefined &&
      lineEnd !== undefined &&
      lineStart > lineEnd
    ) {
      throw new Error("lineStart must be less than or equal to lineEnd");
    }

    const project = this.resolver.resolve(options.repoId);
    const rootReal = fs.realpathSync(project.rootPath);
    const candidate = path.resolve(rootReal, filePath);

    if (!this.isInsideRoot(rootReal, candidate)) {
      throw new Error("Path escapes project root");
    }

    let candidateReal: string;
    try {
      candidateReal = fs.realpathSync(candidate);
    } catch {
      throw new Error(`File not found: ${filePath}`);
    }

    if (!this.isInsideRoot(rootReal, candidateReal)) {
      throw new Error("Path escapes project root");
    }

    const stat = fs.statSync(candidateReal);
    if (!stat.isFile()) {
      throw new Error(`Not a file: ${filePath}`);
    }

    const content = fs.readFileSync(candidateReal, "utf8");
    const lines = content.split("\n");
    const totalLines = lines.length;
    const startLine = lineStart ?? 1;
    const requestedEnd = lineEnd ?? totalLines;
    const startIdx = Math.max(0, startLine - 1);
    const endIdx = Math.min(totalLines, requestedEnd);
    const filteredLines = lines.slice(startIdx, Math.max(startIdx, endIdx));
    const lineCount = filteredLines.length;
    const truncated = lineCount > MAX_LINES;

    let displayContent = filteredLines.slice(0, MAX_LINES).join("\n");
    if (truncated) {
      const excess = lineCount - MAX_LINES;
      displayContent += `\n...\n[Content truncated: ${excess} additional lines omitted]`;
    }

    return {
      repoId: project.repoId,
      filePath,
      lineStart: startLine,
      lineEnd: Math.max(startIdx, endIdx),
      totalLines,
      content: displayContent,
      lineCount,
      truncated,
    };
  }

  private isInsideRoot(rootReal: string, candidate: string): boolean {
    const relative = path.relative(rootReal, candidate);
    return (
      relative !== "" &&
      !relative.startsWith("..") &&
      !path.isAbsolute(relative)
    );
  }
}
