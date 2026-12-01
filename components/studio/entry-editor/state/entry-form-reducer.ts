/**
 * A thin switch over the three `apply-*` transitions and the two slot moves.
 * Every rule lives in the function the case names; nothing decides anything
 * here. ./notes.md#guard-inside-the-transition
 */

import { applyFieldEdit } from "./apply-field-edit";
import { applyPhotoCoordinate, applyPhotoTimestamp } from "./apply-photo-offer";
import { applyRestore } from "./apply-restore";
import { cappedSlotCount, SECTION_PHOTO_CAP, sid } from "./actions";
import type { EntryFormAction, EntryFormState, PhotoSlot, SectionDraft } from "./actions";

/** Swap a section past its neighbour, a no-op at the ends. */
function moveSection(sections: SectionDraft[], id: string, dir: "up" | "down"): SectionDraft[] {
  const at = sections.findIndex((section) => section.id === id);
  const to = dir === "up" ? at - 1 : at + 1;
  if (at === -1 || to < 0 || to >= sections.length) return sections;
  const next = [...sections];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

/** The URLs a ready slot put on the Pod: web, then thumbnail if any. */
const urlsOf = (slots: readonly PhotoSlot[]): string[] =>
  slots.flatMap((slot) =>
    slot.state !== "ready"
      ? []
      : [
          slot.photo.contentUrl,
          ...(slot.photo.thumbnailUrl === undefined ? [] : [slot.photo.thumbnailUrl]),
        ],
  );

/** Apply `edit` to the slots of the section `sectionId` names. */
function inSection(
  state: EntryFormState,
  sectionId: string,
  edit: (slots: PhotoSlot[]) => PhotoSlot[],
): SectionDraft[] {
  return state.sections.map((section) =>
    section.id === sectionId ? { ...section, slots: edit(section.slots) } : section,
  );
}

/** Drop a ready or failed row and queue a ready one's URLs; in flight, a no-op. */
function removeSlot(state: EntryFormState, sectionId: string, key: string): EntryFormState {
  const slot = state.sections.find((s) => s.id === sectionId)?.slots.find((s) => s.key === key);
  if (slot === undefined || (slot.state !== "ready" && slot.state !== "failed")) return state;
  return {
    ...state,
    sections: inSection(state, sectionId, (slots) => slots.filter((s) => s !== slot)),
    removedPhotoUrls: [...state.removedPhotoUrls, ...urlsOf([slot])],
  };
}

/** Swap a ready row with the nearest ready row in `dir`; other rows stay put. */
function moveSlot(slots: PhotoSlot[], key: string, dir: "left" | "right"): PhotoSlot[] {
  const ready = slots.flatMap((slot, at) => (slot.state === "ready" ? [at] : []));
  const i = ready.findIndex((at) => slots[at].key === key);
  const j = dir === "left" ? i - 1 : i + 1;
  if (i === -1 || j < 0 || j >= ready.length) return slots;
  const next = [...slots];
  [next[ready[i]], next[ready[j]]] = [next[ready[j]], next[ready[i]]];
  return next;
}

export function entryFormReducer(state: EntryFormState, action: EntryFormAction): EntryFormState {
  switch (action.kind) {
    case "field":
    case "mode":
    case "status":
      return applyFieldEdit(state, action);
    case "photo-coordinate":
      return applyPhotoCoordinate(state, action);
    case "photo-timestamp":
      return applyPhotoTimestamp(state, action);
    case "restore":
      return { ...applyRestore(state, action), removedPhotoUrls: [] };
    case "section-text":
      return {
        ...state,
        sections: state.sections.map((section) =>
          section.id === action.id ? { ...section, text: action.value } : section,
        ),
      };
    case "section-added":
      return { ...state, sections: [...state.sections, { id: sid(), text: "", slots: [] }] };
    case "section-removed":
      return {
        ...state,
        sections: state.sections.filter((section) => section.id !== action.id),
        removedPhotoUrls: [
          ...state.removedPhotoUrls,
          ...urlsOf(state.sections.find((section) => section.id === action.id)?.slots ?? []),
        ],
      };
    case "section-moved":
      return { ...state, sections: moveSection(state.sections, action.id, action.dir) };
    /* A ROW IS APPENDED AND A ROW IS REPLACED within the section `sectionId`
       names, as functions of the state the reducer is handed rather than of a
       list a render held: ./notes.md#three-deviations-from-the-plans-action-union-each-measured */
    case "slot-added":
      // THE BELT: a section already at the cap returns unchanged — the picker
      // and the pipeline are the first two refusals, not the only ones.
      return {
        ...state,
        sections: state.sections.map((section) =>
          section.id === action.sectionId
            ? cappedSlotCount(section.slots) >= SECTION_PHOTO_CAP
              ? section
              : { ...section, slots: [...section.slots, action.slot] }
            : section,
        ),
      };
    case "slot-settled":
      return {
        ...state,
        sections: state.sections.map((section) =>
          section.id === action.sectionId
            ? {
                ...section,
                slots: section.slots.map((slot) => (slot.key === action.key ? action.slot : slot)),
              }
            : section,
        ),
      };
    case "slot-removed":
      return removeSlot(state, action.sectionId, action.key);
    case "slot-moved":
      return {
        ...state,
        sections: inSection(state, action.sectionId, (slots) =>
          moveSlot(slots, action.key, action.dir),
        ),
      };
    case "removed-photos-pruned":
      return {
        ...state,
        removedPhotoUrls: state.removedPhotoUrls.filter((url) => !action.urls.includes(url)),
      };
    default: {
      /* THE `never` BINDING IS THE POINT: a new action added to the union
         without a case here is a compile error, not a silent no-op. */
      const exhaustive: never = action;
      throw new Error(`unhandled action: ${JSON.stringify(exhaustive)}`);
    }
  }
}
