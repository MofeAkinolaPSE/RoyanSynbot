import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { ConsultationFees } from "@/components/billing/ConsultationFees";
import { PricesToSet, ServicePriceList } from "@/components/billing/PricesToSet";
import { VisitTypeRules } from "@/components/billing/VisitTypeRules";
import { ShowMeHow } from "@/components/tour/ShowMeHow";

/** What the hospital charges: prices still to set, consultations, what each visit type charges, and every other service. */
export default function FeeSchedule() {
  return (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight">Fee Schedule</h1>
          <ShowMeHow only={["fee-schedule"]} />
        </div>
        <p className="text-sm text-muted-foreground">What the hospital charges. New bills use these prices at once.</p>
      </div>
      <PricesToSet />
      <ConsultationFees />
      <VisitTypeRules />
      <ServicePriceList />
    </motion.div>
  );
}
