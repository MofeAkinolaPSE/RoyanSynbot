/**
 * "My details" on My Account (client request, 5 Dec).
 *
 * Each member of staff fills in their own phone number and essentials once; it goes straight onto their HR record, so
 * HR does not type it in. The phone number is also how a doctor is reached by SMS when the front desk or a nurse
 * prompts them (item 4.2). The email shown is the login email, where the sign-in details were sent; IT changes it.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Phone, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const EMPTY = {
  phone: "", alt_phone: "", personal_email: "", specialty: "", license_number: "", date_of_birth: "", gender: "", address: "",
  next_of_kin_name: "", next_of_kin_relationship: "", next_of_kin_phone: "", sms_prompts: true,
};
type Form = typeof EMPTY;

export function useMyDetails() {
  return useQuery({ queryKey: ["my-details"], queryFn: () => api.staff.getMyDetails(), staleTime: 5 * 60_000, retry: false });
}

export function MyDetailsCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const q = useMyDetails();
  const d = q.data;
  const [f, setF] = useState<Form>(EMPTY);
  useEffect(() => {
    if (!d) return;
    setF({
      phone: d.phone ?? "", alt_phone: d.alt_phone ?? "", personal_email: d.personal_email ?? "", specialty: d.specialty ?? "", license_number: d.license_number ?? "",
      date_of_birth: d.date_of_birth ?? "", gender: d.gender ?? "", address: d.address ?? "",
      next_of_kin_name: d.next_of_kin_name ?? "", next_of_kin_relationship: d.next_of_kin_relationship ?? "",
      next_of_kin_phone: d.next_of_kin_phone ?? "", sms_prompts: d.sms_prompts !== false,
    });
  }, [d?.staff_id, d?.updated_at]);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const save = useMutation({
    mutationFn: () => api.staff.putMyDetails(d?.clinical ? f : { ...f, specialty: undefined, license_number: undefined }),
    onSuccess: (r: any) => {
      qc.setQueryData(["my-details"], r);
      toast({ title: "Details saved", description: "Your HR record is updated." });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });

  if (q.isLoading) return <Card><CardContent className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading your details…</CardContent></Card>;
  if (q.isError || !d) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base" data-tour-id="my-details">
          <UserRound className="h-4 w-4" />My details
          {d.missing?.length === 0
            ? <Badge variant="outline" className="ml-auto gap-1 border-green-400 text-xs text-green-700"><CheckCircle2 className="h-3 w-3" />Complete</Badge>
            : <Badge variant="outline" className="ml-auto border-amber-400 text-xs text-amber-700">Missing: {d.missing.join(", ")}</Badge>}
        </CardTitle>
        <CardDescription>
          Goes straight to your HR record. Your phone number is how the hospital reaches you{d.is_doctor ? ", including when you are prompted to see a patient" : ""}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">Phone number <span className="text-red-500">*</span></Label>
            <Input value={f.phone} onChange={set("phone")} placeholder="0803 123 4567" inputMode="tel" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Second phone (optional)</Label>
            <Input value={f.alt_phone} onChange={set("alt_phone")} placeholder="0805 …" inputMode="tel" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Email (sign-in)</Label>
            <Input value={d.email ?? ""} disabled title="IT changes this: it is where your sign-in details were sent" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Personal email (optional)</Label>
            <Input type="email" value={f.personal_email} onChange={set("personal_email")} placeholder="e.g. your Gmail" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Date of birth</Label>
            <Input type="date" value={f.date_of_birth} onChange={set("date_of_birth")} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Gender</Label>
            <Select value={f.gender || undefined} onValueChange={(v) => setF((x) => ({ ...x, gender: v }))}>
              <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent><SelectItem value="female">Female</SelectItem><SelectItem value="male">Male</SelectItem></SelectContent>
            </Select>
          </div>
          {d.clinical && (
            <>
              <div className="space-y-1">
                <Label className="text-xs">{d.is_doctor ? "Specialty" : "Area of practice"}</Label>
                <Input value={f.specialty} onChange={set("specialty")} placeholder={d.is_doctor ? "e.g. Obstetrics & Gynaecology" : "e.g. Midwifery"} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Licence number ({d.is_doctor ? "MDCN" : "council"})</Label>
                <Input value={f.license_number} onChange={set("license_number")} />
              </div>
            </>
          )}
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Home address</Label>
          <Textarea rows={2} value={f.address} onChange={set("address")} />
        </div>
        <div className="rounded-md border p-3">
          <p className="mb-2 text-xs font-medium">Next of kin</p>
          <div className="grid gap-2 sm:grid-cols-3">
            <Input value={f.next_of_kin_name} onChange={set("next_of_kin_name")} placeholder="Name" />
            <Input value={f.next_of_kin_relationship} onChange={set("next_of_kin_relationship")} placeholder="Relationship" />
            <Input value={f.next_of_kin_phone} onChange={set("next_of_kin_phone")} placeholder="Phone" inputMode="tel" />
          </div>
        </div>
        {d.is_doctor && (
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={f.sms_prompts} onCheckedChange={(v) => setF((x) => ({ ...x, sms_prompts: v }))} />
            <Phone className="h-3.5 w-3.5 text-muted-foreground" />Send me patient prompts by SMS as well as in the app
          </label>
        )}
        <div className="flex items-center gap-3">
          <Button disabled={save.isPending || !f.phone.trim()} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save my details
          </Button>
          {d.updated_at && <span className="text-xs text-muted-foreground">Last updated {new Date(d.updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>}
        </div>
      </CardContent>
    </Card>
  );
}
