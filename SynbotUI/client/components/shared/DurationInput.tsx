import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DURATION_UNITS, joinDuration, splitDuration } from "@/lib/clinical-options";

/** How long a drug is taken: any number of days, weeks or months, or ongoing, or a single dose. */
export function DurationInput({ value, onChange }: { value?: string; onChange: (v: string) => void }) {
  const { n, unit: read } = splitDuration(value);
  const [unit, setUnit] = useState(read);          // kept while the number is being typed again
  useEffect(() => { if (value) setUnit(splitDuration(value).unit); }, [value]);
  const counted = unit !== "ongoing" && unit !== "single dose";
  return (
    <div className="flex gap-2">
      {counted && (
        <Input inputMode="numeric" aria-label="For how long" placeholder="e.g. 6" className="w-20 shrink-0" value={n}
               onFocus={(e) => e.target.select()}
               onChange={(e) => onChange(joinDuration(e.target.value.replace(/\D/g, "").slice(0, 3), unit))} />
      )}
      <Select value={unit} onValueChange={(u) => { setUnit(u); onChange(joinDuration(n, u)); }}>
        <SelectTrigger aria-label="Days, weeks or months" className="min-w-0 flex-1"><SelectValue /></SelectTrigger>
        <SelectContent>{DURATION_UNITS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
