/**
 * The hospital number with the card number beside it (client, 17 Dec 2026): the card number is the one written on the
 * patient's paper folder. Screens only know the hospital number, so the cards of every patient on screen are asked for
 * together in one call and kept for the session.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const cards = new Map<string, string | null>();   // null = asked, none on file
let asking = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

function ask(mrn: string) {
  if (cards.has(mrn) || asking.has(mrn)) return;
  asking.add(mrn);
  timer ??= setTimeout(async () => {
    const list = Array.from(asking);
    asking = new Set();
    timer = undefined;
    for (let i = 0; i < list.length; i += 400) {
      const part = list.slice(i, i + 400);
      try {
        const r: any = await api.hospital.patients.cardNumbers(part);
        part.forEach((m) => cards.set(m, r?.cards?.[m] ?? null));
      } catch { /* the hospital number alone is still right; asked again next time */ }
    }
    tell();
  }, 40);
}

/** The card number if it is already known on this screen. */
export const cardOf = (mrn?: string | null): string | null => (mrn ? cards.get(String(mrn)) ?? null : null);

export function useCardNumber(mrn?: string | null): string | null {
  const key = mrn ? String(mrn) : "";
  const card = useSyncExternalStore(subscribe, () => cards.get(key) ?? null);
  useEffect(() => { if (key) ask(key); }, [key]);
  return card;
}

export function Mrn({ v }: { v?: string | null }) {
  const card = useCardNumber(v);
  if (!v) return null;
  return <>{v}{card && <span title="Card number, on the paper folder" className={cn(card.length <= 24 && "whitespace-nowrap")}> · Card {card}</span>}</>;
}

/** Asked gently when a patient has no card number on file: type it and go on, or leave it. */
export function CardNumberPrompt({ patient, className }: { patient: { mrn: string; card_number?: string | null }; className?: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const known = useCardNumber(patient.mrn);
  const [value, setValue] = useState("");
  useEffect(() => setValue(""), [patient.mrn]);
  const save = useMutation({
    mutationFn: () => api.hospital.patients.update(patient.mrn, { card_number: value.trim() } as any),
    onSuccess: (r: any) => {
      cards.set(patient.mrn, r?.card_number ?? value.trim().toUpperCase());
      tell();
      toast({ title: "Card number saved", description: r?.card_also_on ? `The same number is also on ${r.card_also_on}. Check the folder.` : undefined });
      void qc.invalidateQueries({ queryKey: ["patient-profile", patient.mrn] });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  if (patient.card_number || known || !cards.has(patient.mrn)) return null;
  return (
    <form className={cn("flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2", className)}
      onSubmit={(e) => { e.preventDefault(); if (value.trim()) save.mutate(); }}>
      <FolderOpen className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
      <span className="text-sm">No card number on file. Is it on their folder?</span>
      <Input aria-label="Card number" className="h-8 w-40 bg-background" maxLength={120} placeholder="Card number" value={value} onChange={(e) => setValue(e.target.value)} />
      <Button type="submit" size="sm" className="h-8" disabled={!value.trim() || save.isPending}>{save.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
    </form>
  );
}

/** After the card number is changed in the patient's details. */
export function setCardNumber(mrn: string, card: string | null) { cards.set(mrn, card); tell(); }
