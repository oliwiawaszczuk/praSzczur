<script lang="ts">
  import { onMount } from "svelte";
  import MzColumn from "./MzColumn.svelte";
  import MzListModal from "./MzListModal.svelte";
  import BulkEditGroupsModal from "./BulkEditGroupsModal.svelte";
  import ConfirmModal from "./ConfirmModal.svelte";
  import {
    allGroups, loadWieleMz, addGroup, removeGroup, reorderGroups, clearSelection, hasAnySelection,
    groupSets, activeGroupSetId, switchGroupSet, createGroupSet,
  } from "./mzGroups.svelte";

  interface Props {
    mzMin?: number;
    mzMax?: number;
    tolDefault?: number;
    tissueIds?: string[];
    tissueLabels?: Record<string, string>;
    tissueColors?: Record<string, string>;
  }

  let {
    mzMin = 0,
    mzMax = Infinity,
    tolDefault = 0.3,
    tissueIds = [],
    tissueLabels = {},
    tissueColors = {},
  }: Props = $props();

  onMount(() => { loadWieleMz(tolDefault); });

  const groups = $derived(allGroups());

  let mzListModalOpen = $state(false);
  let bulkEditOpen = $state(false);
  let deleteGroupTarget = $state<{ id: string; index: number } | null>(null);

  function confirmRemoveGroup() {
    if (!deleteGroupTarget) return;
    removeGroup(deleteGroupTarget.id);
    deleteGroupTarget = null;
  }

  // ── Drag-to-reorder (Pointer Events) — natywny HTML5 DnD jest niestabilny
  // w webview Tauri, więc ten sam wzorzec co przy przeciąganiu warstw widma
  // w zakładce Widma (Widma.svelte: startDrag/onDragPointerMove/onDragPointerUp). ─
  let draggingIdx = $state<number | null>(null);
  let dragOverIdx = $state<number | null>(null);
  let colsListEl  = $state<HTMLDivElement | null>(null);

  function startDrag(e: PointerEvent, i: number) {
    e.preventDefault();
    draggingIdx = i;
    dragOverIdx = i;
    window.addEventListener("pointermove", onDragPointerMove);
    window.addEventListener("pointerup", onDragPointerUp);
  }

  function onDragPointerMove(e: PointerEvent) {
    if (draggingIdx === null || !colsListEl) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const col = (el as HTMLElement | null)?.closest(".wmz-col") as HTMLElement | null;
    if (!col || !colsListEl.contains(col)) return;
    const idx = Number(col.dataset.idx);
    if (!isNaN(idx)) dragOverIdx = idx;
  }

  function onDragPointerUp() {
    if (draggingIdx !== null && dragOverIdx !== null && dragOverIdx !== draggingIdx) {
      reorderGroups(draggingIdx, dragOverIdx);
    }
    draggingIdx = null;
    dragOverIdx = null;
    window.removeEventListener("pointermove", onDragPointerMove);
    window.removeEventListener("pointerup", onDragPointerUp);
  }
</script>

<div class="wmz-outer">
  <div class="wmz-toolbar">
    <div class="wmz-set-switch">
      <select class="wmz-set-select" value={activeGroupSetId()}
              title="Zestaw grup (zarządzanie: Ustawienia)"
              onchange={(e) => switchGroupSet((e.target as HTMLSelectElement).value)}>
        {#each groupSets() as gs (gs.id)}
          <option value={gs.id}>{gs.name}</option>
        {/each}
      </select>
      <button class="wmz-set-new" title="Nowy zestaw grup" onclick={() => createGroupSet()}>+</button>
    </div>
    <button class="wmz-clear-btn" onclick={() => (mzListModalOpen = true)}>
      Lista m/z
    </button>
    <button class="wmz-clear-btn" onclick={() => (bulkEditOpen = true)} disabled={groups.length === 0}
            title="Zmień zestaw danych i/lub tolerancję we wszystkich kolumnach naraz">
      Zmień wszystkie
    </button>
    <button class="wmz-clear-btn" onclick={clearSelection} disabled={!hasAnySelection()}>
      Wyczyść zaznaczenia
    </button>
  </div>

  <MzListModal open={mzListModalOpen} {tolDefault} onclose={() => (mzListModalOpen = false)} />
  <BulkEditGroupsModal open={bulkEditOpen} {tolDefault} onclose={() => (bulkEditOpen = false)} />

  <ConfirmModal
    open={deleteGroupTarget !== null}
    title="Usunąć kolumnę?"
    message={deleteGroupTarget ? `Usunąć kolumnę "Grupa ${deleteGroupTarget.index + 1}"?` : ""}
    confirmLabel="Usuń"
    danger={true}
    onconfirm={confirmRemoveGroup}
    oncancel={() => (deleteGroupTarget = null)}
  />

  <div class="wmz-wrap" bind:this={colsListEl}>
    {#each groups as group, i (group.id)}
      <div
        class="wmz-col"
        class:drag-over={dragOverIdx === i && draggingIdx !== null && draggingIdx !== i}
        class:dragging={draggingIdx === i}
        data-idx={i}
        role="group"
      >
        <div class="wmz-col-header">
          <span
            class="wmz-handle"
            onpointerdown={(e) => startDrag(e, i)}
            title="Przeciągnij, aby zmienić kolejność"
            role="button"
            tabindex="0"
          >⠿</span>
          <span class="wmz-col-title">Grupa {i + 1}</span>
          <button class="wmz-remove" onclick={() => (deleteGroupTarget = { id: group.id, index: i })} title="Usuń kolumnę">×</button>
        </div>
        <MzColumn
          {group}
          groupIndex={i}
          {mzMin} {mzMax}
          {tissueIds} {tissueLabels} {tissueColors}
        />
      </div>
    {/each}

    <button class="wmz-add" onclick={() => addGroup(tolDefault)}>
      <span class="wmz-add-icon">+</span>
      <span class="wmz-add-label">Dodaj m/z</span>
    </button>
  </div>
</div>

<style>
  .wmz-outer {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .wmz-toolbar {
    flex-shrink: 0;
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 10px 16px 0;
    box-sizing: border-box;
  }

  .wmz-set-switch { display: flex; gap: 6px; margin-right: auto; min-width: 0; }
  .wmz-set-select {
    min-width: 140px;
    max-width: 260px;
    background: #1a1a1a;
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 7px;
    color: #e0e0e0;
    font-size: 0.7rem;
    padding: 5px 6px;
    font-family: inherit;
    outline: none;
  }
  .wmz-set-select:hover { border-color: rgba(255,201,81,0.3); color: #ffc951; }
  .wmz-set-select option { background: #1a1a1a; color: #e0e0e0; }
  .wmz-set-new {
    flex-shrink: 0;
    width: 28px;
    background: rgba(255,255,255,0.06);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 7px;
    color: rgba(255,255,255,0.6);
    font-size: 1rem;
    line-height: 1;
    cursor: pointer;
    font-family: inherit;
  }
  .wmz-set-new:hover { border-color: rgba(255,201,81,0.5); background: rgba(255,201,81,0.1); color: #ffc951; }

  .wmz-clear-btn {
    background: rgba(255,255,255,0.06);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 7px;
    color: rgba(255,255,255,0.6);
    font-size: 0.68rem;
    font-weight: 600;
    letter-spacing: 0.02em;
    padding: 6px 12px;
    cursor: pointer;
    font-family: inherit;
    transition: border-color 0.15s, background 0.15s, color 0.15s;
  }
  .wmz-clear-btn:hover:not(:disabled) {
    border-color: rgba(255,201,81,0.5);
    background: rgba(255,201,81,0.1);
    color: #ffc951;
  }
  .wmz-clear-btn:disabled { opacity: 0.35; cursor: not-allowed; }

  .wmz-wrap {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: row;
    /* one shared scroll for all columns: vertical scroll moves every column
       together, so headers/controls scroll away and tissues get the full height */
    align-items: flex-start;
    gap: 16px;
    padding: 16px;
    box-sizing: border-box;
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-color: rgba(255,255,255,0.12) transparent;
  }

  .wmz-col {
    width: 280px;
    min-width: 280px;
    max-width: 280px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: #1e1e1e;
    border: 1px solid rgba(255,255,255,0.09);
    border-radius: 12px;
    box-shadow: 0 4px 20px rgba(0,0,0,0.35);
    transition: border-color 0.15s, box-shadow 0.15s, opacity 0.15s;
  }

  .wmz-col.dragging { opacity: 0.4; }

  .wmz-col.drag-over {
    border-color: rgba(255,201,81,0.6);
    box-shadow: 0 0 0 2px rgba(255,201,81,0.3), 0 4px 20px rgba(0,0,0,0.35);
  }

  .wmz-col-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-bottom: 1px solid rgba(255,255,255,0.07);
    flex-shrink: 0;
  }

  .wmz-handle {
    cursor: grab;
    color: rgba(255,255,255,0.3);
    font-size: 0.95rem;
    line-height: 1;
    padding: 2px 4px;
    user-select: none;
    transition: color 0.15s;
  }
  .wmz-handle:hover { color: #ffc951; }
  .wmz-handle:active { cursor: grabbing; }

  .wmz-col-title {
    flex: 1;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: rgba(255,255,255,0.4);
  }

  .wmz-remove {
    background: none; border: none; color: rgba(255,255,255,0.25);
    cursor: pointer; font-size: 1rem; padding: 0 2px; line-height: 1;
    font-family: inherit; transition: color 0.15s;
  }
  .wmz-remove:hover { color: #ff6b6b; }

  .wmz-add {
    width: 90px;
    min-width: 90px;
    height: 210px;
    align-self: flex-start;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    background: rgba(255,255,255,0.02);
    border: 1.5px dashed rgba(255,255,255,0.15);
    border-radius: 12px;
    color: rgba(255,255,255,0.35);
    cursor: pointer;
    font-family: inherit;
    transition: border-color 0.18s, color 0.18s, background 0.18s;
  }
  .wmz-add:hover {
    border-color: rgba(255,201,81,0.5);
    color: #ffc951;
    background: rgba(255,201,81,0.05);
  }
  .wmz-add-icon { font-size: 1.6rem; font-weight: 300; line-height: 1; }
  .wmz-add-label {
    font-size: 0.66rem; font-weight: 600; letter-spacing: 0.06em;
    text-transform: uppercase; writing-mode: vertical-rl;
  }
</style>
