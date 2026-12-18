import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen } from 'lucide-react';

interface TreeNode {
  name: string;
  path: string;
  folders: Map<string, TreeNode>;
  files: Array<{ name: string; path: string }>;
}

function buildTree(paths: string[]): TreeNode {
  const root: TreeNode = { name: '', path: '', folders: new Map(), files: [] };
  for (const fullPath of paths) {
    const segments = fullPath.split('/').filter(Boolean);
    let node = root;
    segments.forEach((segment, index) => {
      const isFile = index === segments.length - 1;
      if (isFile) {
        node.files.push({ name: segment, path: fullPath });
        return;
      }
      const path = segments.slice(0, index + 1).join('/');
      if (!node.folders.has(segment)) {
        node.folders.set(segment, { name: segment, path, folders: new Map(), files: [] });
      }
      node = node.folders.get(segment) as TreeNode;
    });
  }
  return root;
}

interface FileTreeProps {
  paths: string[];
  selectedPath: string;
  openPaths?: string[];
  onSelect: (path: string) => void;
}

/** Árvore de arquivos derivada dos caminhos do projeto, com pastas recolhíveis. */
export function FileTree({ paths, selectedPath, openPaths = [], onSelect }: FileTreeProps) {
  const tree = useMemo(() => buildTree(paths), [paths]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const openSet = useMemo(() => new Set(openPaths), [openPaths]);

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNode = (node: TreeNode, depth: number): ReactNode => {
    const folders = [...node.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
    const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name));
    return (
      <>
        {folders.map((folder) => {
          const isCollapsed = collapsed.has(folder.path);
          return (
            <div key={folder.path} role="treeitem" aria-expanded={!isCollapsed}>
              <button
                type="button"
                onClick={() => toggle(folder.path)}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-[11.5px] text-[#4A4640] transition-colors hover:bg-[#EFECE5]/60"
                style={{ paddingLeft: `${6 + depth * 12}px` }}
              >
                {isCollapsed ? (
                  <ChevronRight size={12} aria-hidden="true" className="shrink-0 text-[#8C877E]" />
                ) : (
                  <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-[#8C877E]" />
                )}
                {isCollapsed ? (
                  <Folder size={12} aria-hidden="true" className="shrink-0 text-[#B4AEA2]" />
                ) : (
                  <FolderOpen size={12} aria-hidden="true" className="shrink-0 text-[#B4AEA2]" />
                )}
                <span className="truncate font-medium">{folder.name}</span>
              </button>
              {!isCollapsed ? <div role="group">{renderNode(folder, depth + 1)}</div> : null}
            </div>
          );
        })}
        {files.map((file) => {
          const selected = file.path === selectedPath;
          const isOpen = openSet.has(file.path);
          return (
            <button
              key={file.path}
              type="button"
              role="treeitem"
              aria-selected={selected}
              title={file.path}
              onClick={() => onSelect(file.path)}
              className={`flex w-full cursor-pointer items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-[11.5px] transition-colors ${
                selected
                  ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                  : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
              }`}
              style={{ paddingLeft: `${6 + depth * 12}px` }}
            >
              <FileText size={12} aria-hidden="true" className="shrink-0 text-[#8C877E]" />
              <span className="truncate">{file.name}</span>
              {isOpen ? (
                <span
                  className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-[#D98A6C]"
                  aria-label="arquivo aberto"
                />
              ) : null}
            </button>
          );
        })}
      </>
    );
  };

  return (
    <div
      role="tree"
      aria-label="Árvore de arquivos do projeto"
      className="max-h-[520px] overflow-y-auto thin-scroll rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-1"
    >
      {paths.length === 0 ? (
        <p className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]">Nenhum arquivo indexado.</p>
      ) : (
        renderNode(tree, 0)
      )}
    </div>
  );
}
