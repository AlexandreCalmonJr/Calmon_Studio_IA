/** Contratos da análise estrutural do projeto (aba Arquitetura). */
import { apiJson } from './api';

export interface ArchitectureLayerStat {
  id: string;
  label: string;
  description?: string;
  fileCount: number;
  lineCount: number;
  sharePct: number;
}

export interface DetectedDesignPattern {
  id: string;
  name: string;
  category: string;
  confidence: 'alta' | 'media';
  summary: string;
}

export interface ArchitectureSuggestion {
  id: string;
  title: string;
  severity: 'alta' | 'media' | 'baixa';
  layer: string;
  rationale: string;
  actionSteps: string[];
}

export interface ProjectArchitectureReport {
  analyzedAt: string;
  rootName: string;
  totalFiles: number;
  totalCodeFiles: number;
  totalTestFiles: number;
  totalLines: number;
  layers: ArchitectureLayerStat[];
  patterns: DetectedDesignPattern[];
  suggestions: ArchitectureSuggestion[];
}

/** Análise pesada: o backend varre o projeto inteiro; chamar só sob clique. */
export const fetchArchitectureReport = (): Promise<ProjectArchitectureReport> =>
  apiJson<ProjectArchitectureReport>('/architecture/analyze');
