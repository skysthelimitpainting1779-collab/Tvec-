import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Play, Search, Tag, ZoomIn, ZoomOut } from 'lucide-react';
import type { EntityNode, OntologyClass, RelationEdge, StepHighlightSet } from '../pipeline/types';

interface KnowledgeGraphCanvasProps {
  threadId?: string;
  nodes: Record<string, EntityNode>;
  edges: Record<string, RelationEdge>;
  classes: Record<string, OntologyClass>;
  highlights: StepHighlightSet | null;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  activeClassFilter: string | null;
  onClassFilterChange: (className: string | null) => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onIngestFirstMessage: () => void;
  hasMessages: boolean;
}

interface Point {
  x: number;
  y: number;
}

const VIEW_WIDTH = 1040;
const VIEW_HEIGHT = 680;
const MAX_RENDERED_CANVAS_NODES = 180;

function computeDeterministicLayout(
  nodeList: EntityNode[],
  edgeList: RelationEdge[],
  existingPositions: Record<string, Point>
): Record<string, Point> {
  const positions: Record<string, Point> = { ...existingPositions };

  const validIds = new Set(nodeList.map((n) => n.id));
  for (const key of Object.keys(positions)) {
    if (!validIds.has(key)) {
      delete positions[key];
    }
  }

  nodeList.forEach((node, index) => {
    if (!positions[node.id]) {
      const connectedEdge = edgeList.find(
        (e) =>
          (e.sourceId === node.id && positions[e.targetId]) ||
          (e.targetId === node.id && positions[e.sourceId])
      );
      if (connectedEdge) {
        const anchorId =
          connectedEdge.sourceId === node.id ? connectedEdge.targetId : connectedEdge.sourceId;
        const anchor = positions[anchorId];
        const angle = (index * 2.39996) % (Math.PI * 2);
        positions[node.id] = {
          x: Math.max(110, Math.min(VIEW_WIDTH - 110, anchor.x + Math.cos(angle) * 190)),
          y: Math.max(90, Math.min(VIEW_HEIGHT - 90, anchor.y + Math.sin(angle) * 165)),
        };
      } else {
        const angle = index * 2.39996;
        const radius = 110 + Math.sqrt(index + 1) * 95;
        positions[node.id] = {
          x: Math.max(110, Math.min(VIEW_WIDTH - 110, VIEW_WIDTH / 2 + Math.cos(angle) * radius)),
          y: Math.max(
            90,
            Math.min(VIEW_HEIGHT - 90, VIEW_HEIGHT / 2 + Math.sin(angle) * radius * 0.72)
          ),
        };
      }
    }
  });

  if (nodeList.length <= 1) return positions;

  const iterations = nodeList.length > 140 ? 30 : nodeList.length > 75 ? 60 : 110;
  for (let iter = 0; iter < iterations; iter++) {
    const forces: Record<string, Point> = {};
    for (const n of nodeList) forces[n.id] = { x: 0, y: 0 };

    // Repulsion between node pairs
    for (let i = 0; i < nodeList.length; i++) {
      for (let j = i + 1; j < nodeList.length; j++) {
        const a = nodeList[i];
        const b = nodeList[j];
        const dx = positions[a.id].x - positions[b.id].x;
        const dy = positions[a.id].y - positions[b.id].y;
        const distSq = dx * dx + dy * dy + 0.01;
        const dist = Math.sqrt(distSq);
        const minDist = 250;
        if (dist < minDist * 2.3) {
          const repulse = (minDist * minDist * 0.55) / distSq;
          const fx = (dx / dist) * repulse;
          const fy = (dy / dist) * repulse;
          forces[a.id].x += fx;
          forces[a.id].y += fy;
          forces[b.id].x -= fx;
          forces[b.id].y -= fy;
        }
      }
    }

    // Spring attraction along edges
    for (const edge of edgeList) {
      const pA = positions[edge.sourceId];
      const pB = positions[edge.targetId];
      if (!pA || !pB) continue;
      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const targetLen = 250;
      const pull = (dist - targetLen) * 0.038;
      const fx = (dx / dist) * pull;
      const fy = (dy / dist) * pull;
      forces[edge.sourceId].x += fx;
      forces[edge.sourceId].y += fy;
      forces[edge.targetId].x -= fx;
      forces[edge.targetId].y -= fy;
    }

    // Gentle centering force
    for (const n of nodeList) {
      forces[n.id].x += (VIEW_WIDTH / 2 - positions[n.id].x) * 0.003;
      forces[n.id].y += (VIEW_HEIGHT / 2 - positions[n.id].y) * 0.003;
      positions[n.id] = {
        x: Math.max(
          105,
          Math.min(VIEW_WIDTH - 105, positions[n.id].x + Math.max(-26, Math.min(26, forces[n.id].x)))
        ),
        y: Math.max(
          85,
          Math.min(VIEW_HEIGHT - 85, positions[n.id].y + Math.max(-26, Math.min(26, forces[n.id].y)))
        ),
      };
    }
  }

  return positions;
}

function computeAutoFit(
  nodeList: EntityNode[],
  positions: Record<string, Point>
): { zoom: number; pan: Point } {
  const pts = nodeList.map((n) => positions[n.id]).filter(Boolean);
  if (pts.length === 0) return { zoom: 1, pan: { x: 0, y: 0 } };
  if (pts.length === 1) {
    return {
      zoom: 1.15,
      pan: {
        x: VIEW_WIDTH / 2 - pts[0].x * 1.15,
        y: VIEW_HEIGHT / 2 - pts[0].y * 1.15,
      },
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const padX = 72;
  const padY = 64;
  const boxW = Math.max(240, maxX - minX + padX * 2);
  const boxH = Math.max(180, maxY - minY + padY * 2);
  const fitZoom = Math.min(1.45, Math.max(0.55, Math.min(VIEW_WIDTH / boxW, VIEW_HEIGHT / boxH)));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  return {
    zoom: Number(fitZoom.toFixed(2)),
    pan: {
      x: VIEW_WIDTH / 2 - cx * fitZoom,
      y: VIEW_HEIGHT / 2 - cy * fitZoom,
    },
  };
}

export const KnowledgeGraphCanvas: React.FC<KnowledgeGraphCanvasProps> = ({
  threadId = 'default',
  nodes,
  edges,
  classes,
  highlights,
  selectedNodeId,
  selectedEdgeId,
  activeClassFilter,
  onClassFilterChange,
  onSelectNode,
  onSelectEdge,
  onIngestFirstMessage,
  hasMessages,
}) => {
  const nodeList = useMemo(() => Object.values(nodes), [nodes]);
  const edgeList = useMemo(() => Object.values(edges), [edges]);

  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [hasManualCamera, setHasManualCamera] = useState(false);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [nodeSearch, setNodeSearch] = useState('');
  const [edgeLabelMode, setEdgeLabelMode] = useState<'auto' | 'all' | 'focus'>('auto');

  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<Point>({ x: 0, y: 0 });
  const svgRef = useRef<SVGSVGElement | null>(null);
  const positionsRef = useRef<Record<string, Point>>({});
  positionsRef.current = positions;
  const lastThreadIdRef = useRef<string>(threadId);

  const { filteredCount, renderNodeList, visibleNodeIds } = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    const matched = nodeList.filter((n) => {
      if (activeClassFilter && n.className !== activeClassFilter) return false;
      if (!q) return true;
      return (
        n.label.toLowerCase().includes(q) ||
        n.className.toLowerCase().includes(q) ||
        n.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });

    if (matched.length <= MAX_RENDERED_CANVAS_NODES) {
      return {
        filteredCount: matched.length,
        renderNodeList: matched,
        visibleNodeIds: new Set(matched.map((n) => n.id)),
      };
    }

    const sorted = [...matched].sort((a, b) => b.mentionCount - a.mentionCount);
    const pickedIds = new Set(sorted.slice(0, MAX_RENDERED_CANVAS_NODES).map((n) => n.id));
    if (selectedNodeId && nodes[selectedNodeId]) {
      pickedIds.add(selectedNodeId);
      for (const e of edgeList) {
        if (e.sourceId === selectedNodeId) pickedIds.add(e.targetId);
        if (e.targetId === selectedNodeId) pickedIds.add(e.sourceId);
      }
    }
    const subset = matched.filter((n) => pickedIds.has(n.id));
    return {
      filteredCount: matched.length,
      renderNodeList: subset,
      visibleNodeIds: pickedIds,
    };
  }, [nodeList, edgeList, nodes, activeClassFilter, nodeSearch, selectedNodeId]);

  const visibleEdges = useMemo(
    () =>
      edgeList.filter(
        (e) => visibleNodeIds.has(e.sourceId) && visibleNodeIds.has(e.targetId)
      ),
    [edgeList, visibleNodeIds]
  );

  const showAllEdgeLabels =
    edgeLabelMode === 'all' || (edgeLabelMode === 'auto' && visibleEdges.length <= 16);

  const graphFingerprint = useMemo(() => {
    const nKeys = renderNodeList
      .map((n) => n.id)
      .sort()
      .join(',');
    const eKeys = visibleEdges
      .map((e) => e.id)
      .sort()
      .join(',');
    return `${threadId}::${nKeys}::${eKeys}`;
  }, [threadId, renderNodeList, visibleEdges]);

  useEffect(() => {
    const threadChanged = lastThreadIdRef.current !== threadId;
    if (threadChanged) {
      lastThreadIdRef.current = threadId;
      setHasManualCamera(false);
      setNodeSearch('');
      setHoveredNodeId(null);
    }

    if (renderNodeList.length === 0) {
      setPositions({});
      positionsRef.current = {};
      setHasManualCamera(false);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }

    const basePositions = threadChanged ? {} : positionsRef.current;
    const nextPositions = computeDeterministicLayout(renderNodeList, visibleEdges, basePositions);
    positionsRef.current = nextPositions;
    setPositions(nextPositions);

    if (threadChanged || !hasManualCamera) {
      const fit = computeAutoFit(renderNodeList, nextPositions);
      setZoom(fit.zoom);
      setPan(fit.pan);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphFingerprint, hasManualCamera]);

  useEffect(() => {
    if (activeClassFilter && !classes[activeClassFilter]) {
      onClassFilterChange(null);
    }
  }, [classes, activeClassFilter, onClassFilterChange]);

  // Pair grouping for curving parallel/bidirectional edges cleanly
  const edgePairMeta = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const edge of visibleEdges) {
      const key =
        edge.sourceId < edge.targetId
          ? `${edge.sourceId}::${edge.targetId}`
          : `${edge.targetId}::${edge.sourceId}`;
      const list = groups.get(key) ?? [];
      list.push(edge.id);
      groups.set(key, list);
    }
    const meta: Record<string, { index: number; total: number }> = {};
    for (const ids of groups.values()) {
      ids.forEach((id, idx) => {
        meta[id] = { index: idx, total: ids.length };
      });
    }
    return meta;
  }, [visibleEdges]);

  // 1-hop focus neighborhood when hovering or selecting a node
  const focusNodeId = hoveredNodeId ?? selectedNodeId;
  const focusedNeighborIds = useMemo(() => {
    if (!focusNodeId) return null;
    const set = new Set<string>([focusNodeId]);
    for (const e of visibleEdges) {
      if (e.sourceId === focusNodeId) set.add(e.targetId);
      if (e.targetId === focusNodeId) set.add(e.sourceId);
    }
    return set;
  }, [focusNodeId, visibleEdges]);

  const classList = useMemo(
    () => Object.values(classes).sort((a, b) => b.instanceCount - a.instanceCount),
    [classes]
  );

  const clientToSvgPoint = (clientX: number, clientY: number): Point => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const scaleX = VIEW_WIDTH / rect.width;
    const scaleY = VIEW_HEIGHT / rect.height;
    return {
      x: ((clientX - rect.left) * scaleX - pan.x) / zoom,
      y: ((clientY - rect.top) * scaleY - pan.y) / zoom,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingNodeId) {
      const pt = clientToSvgPoint(e.clientX, e.clientY);
      setPositions((prev) => ({
        ...prev,
        [draggingNodeId]: {
          x: Math.max(60, Math.min(VIEW_WIDTH - 60, pt.x)),
          y: Math.max(50, Math.min(VIEW_HEIGHT - 50, pt.y)),
        },
      }));
    } else if (isPanning) {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const dx = ((e.clientX - panStartRef.current.x) * VIEW_WIDTH) / rect.width;
      const dy = ((e.clientY - panStartRef.current.y) * VIEW_HEIGHT) / rect.height;
      panStartRef.current = { x: e.clientX, y: e.clientY };
      setHasManualCamera(true);
      setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
    }
  };

  const handlePointerUp = () => {
    setDraggingNodeId(null);
    setIsPanning(false);
  };

  const handleFitView = () => {
    setHasManualCamera(false);
    const fit = computeAutoFit(renderNodeList, positions);
    setZoom(fit.zoom);
    setPan(fit.pan);
  };

  if (nodeList.length === 0) {
    return (
      <div
        data-testid="knowledge-graph-canvas"
        data-node-count={0}
        data-edge-count={0}
        className="flex-1 bg-slate-50 flex flex-col items-center justify-center p-8 text-center"
      >
        <div className="max-w-md space-y-3">
          <h3 className="font-display text-lg font-semibold text-slate-900">
            {hasMessages ? 'Ready to map this thread' : 'Add a message to begin'}
          </h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            {hasMessages
              ? 'Click below to process the first message and watch people, topics, and connections appear automatically.'
              : 'Type a message in the left panel or upload a CSV file to build your visual knowledge map.'}
          </p>
          {hasMessages && (
            <button
              type="button"
              onClick={onIngestFirstMessage}
              className="mt-2 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Analyze First Message</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="knowledge-graph-canvas"
      data-node-count={nodeList.length}
      data-edge-count={edgeList.length}
      className="flex-1 relative bg-slate-50 overflow-hidden flex flex-col min-h-[400px]"
    >
      {/* Top Graph Toolbar: Class Filters + Search + Label & Zoom Controls */}
      <div className="px-3 py-2 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
        <div className="flex-1 min-w-0 overflow-x-auto flex items-center gap-1.5 pr-2">
          <button
            type="button"
            onClick={() => onClassFilterChange(null)}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              activeClassFilter === null
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            All ({nodeList.length})
          </button>
          {classList.map((cls) => {
            const active = activeClassFilter === cls.name;
            return (
              <button
                key={cls.name}
                type="button"
                onClick={() => onClassFilterChange(active ? null : cls.name)}
                className={`px-2.5 py-1 text-xs font-medium rounded inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-700 bg-slate-100 hover:bg-slate-200'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-xs shrink-0"
                  style={{ backgroundColor: active ? '#ffffff' : cls.colorHex }}
                  aria-hidden="true"
                />
                <span>{cls.name}</span>
                <span className="font-mono tabular-nums opacity-75">{cls.instanceCount}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1 shrink-0 pl-1.5 border-l border-slate-200 bg-white">
          <div className="relative hidden sm:block">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <label htmlFor="graph-node-search" className="sr-only">
              Find node in graph
            </label>
            <input
              id="graph-node-search"
              type="text"
              value={nodeSearch}
              onChange={(e) => setNodeSearch(e.target.value)}
              placeholder="Find node..."
              className="w-32 pl-6 pr-2 py-1 text-xs bg-slate-50 border border-slate-200 rounded focus:outline-none focus:border-blue-600"
            />
          </div>

          <button
            type="button"
            onClick={() =>
              setEdgeLabelMode((mode) => {
                if (mode === 'all') return 'focus';
                if (mode === 'focus') return 'all';
                return visibleEdges.length <= 16 ? 'focus' : 'all';
              })
            }
            aria-pressed={showAllEdgeLabels}
            title="Toggle all edge labels vs focus-only labels"
            className={`px-2 py-1 text-xs font-medium rounded inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
              showAllEdgeLabels
                ? 'bg-slate-100 text-slate-800 hover:bg-slate-200'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Tag className="w-3 h-3" aria-hidden="true" />
            <span className="hidden lg:inline">{showAllEdgeLabels ? 'Labels' : 'Focus'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setHasManualCamera(true);
              setZoom((z) => Math.min(2.0, Number((z + 0.18).toFixed(2))));
            }}
            aria-label="Zoom in graph"
            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setHasManualCamera(true);
              setZoom((z) => Math.max(0.45, Number((z - 0.18).toFixed(2))));
            }}
            aria-label="Zoom out graph"
            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleFitView}
            aria-label="Fit graph to view"
            title="Fit graph to view"
            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {filteredCount > renderNodeList.length && (
        <div className="px-3.5 py-1.5 bg-blue-50/80 border-b border-blue-200 text-xs text-blue-800 flex items-center justify-between gap-2">
          <span>
            Showing top <strong className="font-mono tabular-nums">{renderNodeList.length}</strong> of{' '}
            <strong className="font-mono tabular-nums">{filteredCount}</strong> matching nodes — filter by class or search to focus.
          </span>
        </div>
      )}

      {/* Interactive SVG Canvas */}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        className="flex-1 w-full h-full select-none touch-none cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          if (e.target === svgRef.current) {
            setIsPanning(true);
            panStartRef.current = { x: e.clientX, y: e.clientY };
            onSelectNode(null);
            onSelectEdge(null);
          }
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
      >
        <defs>
          <pattern id="graph-grid" width="32" height="32" patternUnits="userSpaceOnUse">
            <path d="M 32 0 L 0 0 0 32" fill="none" stroke="#e2e8f0" strokeWidth="0.6" />
          </pattern>
          <marker
            id="arrow-default"
            viewBox="0 0 10 10"
            refX="23"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#94a3b8" />
          </marker>
          <marker
            id="arrow-highlight"
            viewBox="0 0 10 10"
            refX="23"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#2563eb" />
          </marker>
        </defs>

        <rect width={VIEW_WIDTH} height={VIEW_HEIGHT} fill="url(#graph-grid)" />

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Edges */}
          {visibleEdges.map((edge) => {
            const p1 = positions[edge.sourceId];
            const p2 = positions[edge.targetId];
            if (!p1 || !p2) return null;

            const isAdded = highlights?.addedEdgeIds.includes(edge.id) ?? false;
            const isUpdated = highlights?.updatedEdgeIds.includes(edge.id) ?? false;
            const isSelected = selectedEdgeId === edge.id;
            const isConnectedToFocus =
              !focusNodeId || edge.sourceId === focusNodeId || edge.targetId === focusNodeId;

            const strokeColor =
              isSelected || isAdded
                ? '#2563eb'
                : isUpdated
                  ? '#0d9488'
                  : focusNodeId && isConnectedToFocus
                    ? '#475569'
                    : '#cbd5e1';

            // Self-loop arc vs curved Bezier edge between two distinct nodes
            const isSelfLoop = edge.sourceId === edge.targetId;
            const meta = edgePairMeta[edge.id] ?? { index: 0, total: 1 };
            let pathD: string;
            let labelX: number;
            let labelY: number;

            if (isSelfLoop) {
              const loopOffset = meta.index * 18;
              const topY = p1.y - 78 - loopOffset;
              pathD = `M ${p1.x - 10} ${p1.y - 20} C ${p1.x - 42 - loopOffset * 0.4} ${topY}, ${p1.x + 42 + loopOffset * 0.4} ${topY}, ${p1.x + 10} ${p1.y - 20}`;
              labelX = p1.x;
              labelY = topY + 12;
            } else {
              const dx = p2.x - p1.x;
              const dy = p2.y - p1.y;
              const len = Math.sqrt(dx * dx + dy * dy) || 1;
              const nx = -dy / len;
              const ny = dx / len;
              const curveStep = meta.total > 1 ? (meta.index - (meta.total - 1) / 2) * 44 : 18;
              const ctrlX = (p1.x + p2.x) / 2 + nx * curveStep;
              const ctrlY = (p1.y + p2.y) / 2 + ny * curveStep;
              pathD = `M ${p1.x} ${p1.y} Q ${ctrlX} ${ctrlY} ${p2.x} ${p2.y}`;
              // Quadratic Bezier midpoint (t = 0.5)
              labelX = 0.25 * p1.x + 0.5 * ctrlX + 0.25 * p2.x;
              labelY = 0.25 * p1.y + 0.5 * ctrlY + 0.25 * p2.y;
            }

            const predLabel = edge.predicate.replace(/_/g, ' ');
            const showLabel =
              showAllEdgeLabels || isSelected || isAdded || (focusNodeId !== null && isConnectedToFocus);

            return (
              <g
                key={edge.id}
                className="cursor-pointer transition-opacity duration-150"
                style={{ opacity: focusNodeId && !isConnectedToFocus ? 0.16 : 1 }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEdge(edge.id);
                }}
              >
                <path
                  d={pathD}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                />
                <path
                  d={pathD}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={
                    isSelected || isAdded
                      ? 2.4
                      : focusNodeId && isConnectedToFocus
                        ? 2.1
                        : Math.min(2.6, 1.3 + edge.weight * 0.25)
                  }
                  markerEnd={
                    isSelfLoop
                      ? undefined
                      : isSelected || isAdded
                        ? 'url(#arrow-highlight)'
                        : 'url(#arrow-default)'
                  }
                />
                {showLabel && (
                  <g>
                    <rect
                      x={labelX - predLabel.length * 3.2 - 7}
                      y={labelY - 10}
                      width={predLabel.length * 6.4 + 14}
                      height={20}
                      rx={4}
                      fill={isSelected || isAdded ? '#eff6ff' : '#ffffff'}
                      fillOpacity={0.95}
                      stroke={isSelected || isAdded ? '#93c5fd' : '#e2e8f0'}
                      strokeWidth={1}
                    />
                    <text
                      x={labelX}
                      y={labelY + 3.5}
                      textAnchor="middle"
                      className="font-mono text-[10.5px] font-medium"
                      fill={isSelected || isAdded ? '#1d4ed8' : '#334155'}
                    >
                      {predLabel}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {renderNodeList.map((node) => {
              const pos = positions[node.id];
              if (!pos) return null;

              const clsColor = classes[node.className]?.colorHex ?? '#475569';
              const isAdded = highlights?.addedNodeIds.includes(node.id) ?? false;
              const isUpdated = highlights?.updatedNodeIds.includes(node.id) ?? false;
              const isSelected = selectedNodeId === node.id;
              const isDimmed =
                focusedNeighborIds !== null && !focusedNeighborIds.has(node.id);
              const radius = Math.min(27, 18 + node.mentionCount * 1.4);
              const displayLabel =
                node.label.length > 24 ? `${node.label.slice(0, 22)}...` : node.label;
              const labelBoxWidth = Math.max(66, displayLabel.length * 7 + 16);

              return (
                <g
                  key={node.id}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  className="cursor-pointer transition-opacity duration-150"
                  style={{ opacity: isDimmed ? 0.2 : 1 }}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((cur) => (cur === node.id ? null : cur))}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setDraggingNodeId(node.id);
                    onSelectNode(node.id);
                  }}
                >
                  {(isSelected || isAdded || isUpdated) && (
                    <circle
                      r={radius + 5}
                      fill="none"
                      stroke={isSelected ? '#0f172a' : isAdded ? '#2563eb' : '#0d9488'}
                      strokeWidth={isSelected ? 2.2 : 1.9}
                      strokeDasharray={isUpdated && !isSelected && !isAdded ? '3 2' : undefined}
                    />
                  )}
                  <circle r={radius} fill="#ffffff" stroke={clsColor} strokeWidth={2.75} />
                  <circle r={radius - 5} fill={clsColor} fillOpacity={0.14} />
                  <text
                    y={4}
                    textAnchor="middle"
                    className="font-mono text-[10.5px] font-bold"
                    fill={clsColor}
                  >
                    {node.className.slice(0, 3).toUpperCase()}
                  </text>

                  {/* Crisp label halo so edges never obscure node title */}
                  <rect
                    x={-labelBoxWidth / 2}
                    y={radius + 5}
                    width={labelBoxWidth}
                    height={31}
                    rx={4}
                    fill="#ffffff"
                    fillOpacity={0.92}
                    stroke={isSelected ? '#cbd5e1' : 'transparent'}
                    strokeWidth={1}
                  />
                  <text
                    y={radius + 19}
                    textAnchor="middle"
                    className="text-[12.5px] font-semibold"
                    fill="#0f172a"
                  >
                    {displayLabel}
                  </text>
                  <text
                    y={radius + 32}
                    textAnchor="middle"
                    className="text-[10.5px] font-medium"
                    fill="#64748b"
                  >
                    {node.className}
                  </text>
                </g>
              );
            })}
        </g>
      </svg>

      {/* Bottom Legend Bar */}
      <div className="px-4 py-2 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border-2 border-blue-600 inline-block" />
            <span>Added this step</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border-2 border-dashed border-teal-600 inline-block" />
            <span>Reinforced / alias linked</span>
          </span>
        </div>
        <span className="hidden sm:inline text-slate-500">
          Hover node to focus neighborhood · Drag to arrange · Click to inspect
        </span>
      </div>
    </div>
  );
};
