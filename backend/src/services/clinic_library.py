"""The specialty clinic templates Roy ships (Specialist Clinics > Clinic templates, 28 Dec 2026).

A hospital adds a clinic template from this library, copies one it has, or starts blank, then renames it and changes
anything: sections, fields, units and normal ranges, choices, the usual tests and scans, the common diagnoses and the
follow-up. Nothing here is used until a hospital adds it; a template added from here can go back to this version.

Fields are written short here and expanded by `expand`:
    "Label"                       text
    "Label:ta"                    a paragraph
    "Label:n:unit:low-high"       a number, with its unit and normal range (both optional)
    "Label:yn"                    yes / no
    "Label:c:A/B/C"               one of a list
    "Label:m:A/B/C"               any of a list
    "Label:d"                     a date
    "Label:s"                     a 0 to 10 scale
    "Label:side"                  right / left / both
    "# Title"                     a section heading
A field's key is its label in lower case with underscores (two fields with the same label get _2, _3)."""
from __future__ import annotations

import re
from typing import Any, Dict, List

# ── Shared sections ───────────────────────────────────────────────────────────────────────────────────────────────────
HISTORY = ["# History", "Presenting complaint:ta", "Duration", "History of presenting complaint:ta"]
BACKGROUND = ["# Background", "Past medical history:ta", "Past surgical history:ta", "Current medications:ta",
              "Drug allergies", "Family history:ta", "Social history (smoking, alcohol, occupation):ta"]
VITALS = ["# Vital signs", "Blood pressure:t", "Pulse:n:bpm:60-100", "Temperature:n:°C:36.1-37.5", "Respiratory rate:n:/min:12-20",
          "SpO2:n:%:95-100", "Weight:n:kg", "Height:n:cm"]
PLAN = ["# Assessment and plan", "Diagnosis:ta", "Differential diagnoses:ta", "Investigations ordered:ta", "Treatment and medications:ta",
        "Procedure planned:ta", "Patient education and counselling:ta", "Referral:ta", "Follow-up in (weeks):n:weeks"]


def T(key, name, about, fields, orders, diagnoses, follow_up=4):
    return {"key": key, "name": name, "specialty": key, "about": about, "fields": fields, "order_sets": orders,
            "diagnoses": [{"code": c, "label": l} for c, l in diagnoses], "follow_up_weeks": follow_up}


LIBRARY = [
    T("urology", "Urology clinic", "Prostate, stones, the urinary tract and stents.",
      HISTORY + ["# Urinary symptoms (IPSS)", "Incomplete emptying:c:Never/Less than 1 in 5/Less than half/About half/More than half/Almost always",
                 "Frequency:c:Never/Less than 1 in 5/Less than half/About half/More than half/Almost always",
                 "Intermittency:c:Never/Less than 1 in 5/Less than half/About half/More than half/Almost always",
                 "Urgency:c:Never/Less than 1 in 5/Less than half/About half/More than half/Almost always",
                 "Weak stream:c:Never/Less than 1 in 5/Less than half/About half/More than half/Almost always",
                 "Straining:c:Never/Less than 1 in 5/Less than half/About half/More than half/Almost always",
                 "Nocturia (times a night):n::0-1", "IPSS total:n:/35:0-7", "Quality of life due to urinary symptoms:c:Delighted/Pleased/Mostly satisfied/Mixed/Mostly dissatisfied/Unhappy/Terrible",
                 "Haematuria:c:None/Microscopic/Visible", "Dysuria:yn", "Retention episodes:yn", "Catheter in place:c:None/Urethral/Suprapubic",
                 "Loin pain:side", "Erectile function concern:yn"]
      + BACKGROUND + VITALS
      + ["# Examination", "Abdomen:ta", "Bladder palpable:yn", "External genitalia:ta", "Digital rectal examination:ta",
         "Prostate size (estimated):n:g:20-30", "Prostate consistency:c:Smooth/Firm/Hard/Nodular", "Renal angle tenderness:side",
         "# Results", "PSA:n:ng/mL:0-4", "Urine microscopy:ta", "Ultrasound (kidneys, bladder, prostate):ta", "Post-void residual:n:mL:0-50",
         "Uroflowmetry (Qmax):n:mL/s:15-50", "Creatinine:n:µmol/L:60-110", "Stent in place:c:No/Right/Left/Both", "Stent inserted on:d", "Stent due out on:d"]
      + PLAN,
      ["PSA", "Urinalysis", "Urine MCS", "E/U/Cr", "FBC", "Abdominopelvic ultrasound", "Post-void residual", "Uroflowmetry", "CT urogram"],
      [("N40", "Benign prostatic hyperplasia"), ("C61", "Prostate cancer"), ("N20.0", "Kidney stone"), ("N20.1", "Ureteric stone"),
       ("N39.0", "Urinary tract infection"), ("R31", "Haematuria"), ("R33", "Retention of urine"), ("N35.9", "Urethral stricture"),
       ("N52.9", "Erectile dysfunction"), ("N43.3", "Hydrocele"), ("I86.1", "Varicocele"), ("N13.3", "Hydronephrosis")], 6),

    T("general_surgery", "General surgery clinic", "Lumps, hernias, the abdomen, breast and wounds.",
      HISTORY + ["Pain score:s", "Lump present:yn", "Lump site", "Change in bowel habit:yn", "Weight loss:yn", "Vomiting:yn"]
      + BACKGROUND + VITALS
      + ["# Examination", "General appearance:ta", "Abdomen:ta", "Hernia:c:None/Inguinal/Umbilical/Paraumbilical/Incisional/Femoral/Epigastric",
         "Hernia side:side", "Reducible:yn", "Lump size:n:cm", "Lump consistency:c:Soft/Firm/Hard/Cystic/Fluctuant", "Lump mobile:yn", "Tender:yn",
         "Breast examination:ta", "Wound:ta", "Digital rectal examination:ta", "# Results", "Ultrasound:ta", "FBC:ta", "Histology:ta"]
      + ["# Fitness for surgery", "ASA grade:c:I/II/III/IV/V", "Fasting instructions given:yn", "Consent discussed:yn"] + PLAN,
      ["FBC", "E/U/Cr", "Clotting profile", "Group and crossmatch", "Abdominal ultrasound", "Chest X-ray", "ECG", "Histology"],
      [("K40.9", "Inguinal hernia"), ("K42.9", "Umbilical hernia"), ("K80.2", "Gallstones"), ("K35.8", "Appendicitis"),
       ("D17.9", "Lipoma"), ("L72.1", "Sebaceous cyst"), ("N63", "Breast lump"), ("I84.9", "Haemorrhoids"), ("K60.2", "Anal fissure"),
       ("E04.9", "Goitre"), ("L02.9", "Abscess"), ("T81.4", "Wound infection")]),

    T("internal_medicine", "Physician (internal medicine) clinic", "Adults with medical conditions: blood pressure, diabetes, infections and more.",
      HISTORY + ["# Review of systems", "Fever:yn", "Headache:yn", "Chest pain:yn", "Breathlessness:yn", "Cough:yn", "Abdominal pain:yn",
                 "Urinary symptoms:yn", "Joint pains:yn", "Weight change:c:None/Loss/Gain"]
      + BACKGROUND + VITALS
      + ["# Examination", "General (pallor, jaundice, cyanosis, oedema):ta", "Cardiovascular:ta", "Respiratory:ta", "Abdomen:ta", "Nervous system:ta",
         "# Results", "Random blood sugar:n:mmol/L:3.9-7.8", "Fasting blood sugar:n:mmol/L:3.9-5.5", "HbA1c:n:%:4-5.6", "Malaria parasite:c:Not done/Negative/Positive",
         "Widal / typhoid test:ta", "FBC:ta", "E/U/Cr:ta", "Lipid profile:ta", "Urinalysis:ta"] + PLAN,
      ["FBC", "Malaria parasite", "Random blood sugar", "HbA1c", "E/U/Cr", "Lipid profile", "LFT", "Urinalysis", "Chest X-ray", "ECG"],
      [("I10", "Essential hypertension"), ("E11.9", "Type 2 diabetes"), ("B54", "Malaria"), ("A01.0", "Typhoid fever"), ("J18.9", "Pneumonia"),
       ("D64.9", "Anaemia"), ("N18.9", "Chronic kidney disease"), ("K29.7", "Gastritis"), ("B20", "HIV disease"), ("E78.5", "Dyslipidaemia")]),

    T("cardiology", "Cardiology clinic", "The heart and blood pressure.",
      HISTORY + ["Chest pain:c:None/Typical angina/Atypical/Non-cardiac", "Breathlessness (NYHA class):c:I/II/III/IV", "Orthopnoea:yn",
                 "Paroxysmal nocturnal dyspnoea:yn", "Palpitations:yn", "Syncope or near-syncope:yn", "Leg swelling:yn"]
      + BACKGROUND + ["Risk factors:m:Hypertension/Diabetes/Smoking/Dyslipidaemia/Obesity/Family history/CKD"] + VITALS
      + ["# Examination", "JVP:ta", "Apex beat:ta", "Heart sounds:ta", "Murmur:ta", "Chest:ta", "Peripheral pulses:ta", "Pedal oedema:c:None/Pitting to ankle/To knee/Above knee",
         "# Results", "ECG:ta", "Echocardiogram:ta", "Ejection fraction:n:%:55-70", "Troponin:ta", "Lipid profile:ta", "Chest X-ray:ta",
         "24-hour BP or Holter:ta"] + PLAN,
      ["ECG", "Echocardiogram", "Chest X-ray", "Lipid profile", "Troponin", "E/U/Cr", "FBC", "HbA1c", "24-hour ambulatory BP"],
      [("I10", "Hypertension"), ("I11.0", "Hypertensive heart disease with heart failure"), ("I50.9", "Heart failure"), ("I20.9", "Angina"),
       ("I25.1", "Ischaemic heart disease"), ("I48", "Atrial fibrillation"), ("I42.9", "Cardiomyopathy"), ("I05.9", "Rheumatic heart disease"),
       ("I34.0", "Mitral regurgitation"), ("I35.0", "Aortic stenosis")]),

    T("nephrology", "Kidney (nephrology) clinic", "Kidney disease, dialysis planning and fluid balance.",
      HISTORY + ["Swelling:yn", "Reduced urine output:yn", "Frothy urine:yn", "Itching:yn", "Nausea or poor appetite:yn"]
      + BACKGROUND + ["Cause risk factors:m:Hypertension/Diabetes/HIV/Sickle cell/Herbal medicines/NSAIDs/Family history"] + VITALS
      + ["# Examination", "Oedema:ta", "Fluid status:c:Dry/Euvolaemic/Overloaded", "Chest:ta", "Dialysis access:c:None/Catheter/AV fistula",
         "# Results", "Creatinine:n:µmol/L:60-110", "Urea:n:mmol/L:2.5-7.8", "eGFR:n:mL/min:90-120", "CKD stage:c:1/2/3a/3b/4/5/5D",
         "Potassium:n:mmol/L:3.5-5.1", "Bicarbonate:n:mmol/L:22-29", "Haemoglobin:n:g/dL:12-16", "Urine protein:c:Nil/Trace/+/++/+++",
         "Urine albumin-creatinine ratio:n:mg/mmol:0-3", "Renal ultrasound:ta"] + PLAN,
      ["E/U/Cr", "eGFR", "Urinalysis", "Urine ACR", "FBC", "Calcium and phosphate", "Renal ultrasound", "Hepatitis B and C", "HIV screening"],
      [("N18.3", "CKD stage 3"), ("N18.4", "CKD stage 4"), ("N18.5", "CKD stage 5"), ("N17.9", "Acute kidney injury"), ("N04.9", "Nephrotic syndrome"),
       ("E11.2", "Diabetic kidney disease"), ("I12.9", "Hypertensive kidney disease"), ("N28.9", "Kidney disorder")], 4),

    T("gastroenterology", "Gastroenterology clinic", "The stomach, bowel and liver.",
      HISTORY + ["Abdominal pain site", "Pain score:s", "Heartburn:yn", "Nausea or vomiting:yn", "Difficulty swallowing:yn",
                 "Bowel habit:c:Normal/Constipation/Diarrhoea/Alternating", "Blood in stool:c:None/Fresh/Black (melaena)", "Jaundice:yn", "Weight loss:yn"]
      + BACKGROUND + ["Alcohol (units a week):n:units:0-14"] + VITALS
      + ["# Examination", "Jaundice:yn", "Abdomen:ta", "Liver span:n:cm", "Splenomegaly:yn", "Ascites:c:None/Mild/Moderate/Tense", "Digital rectal examination:ta",
         "# Results", "LFT:ta", "Hepatitis B surface antigen:c:Not done/Negative/Positive", "Hepatitis C antibody:c:Not done/Negative/Positive",
         "H. pylori:c:Not done/Negative/Positive", "Stool occult blood:c:Not done/Negative/Positive", "Abdominal ultrasound:ta", "Endoscopy:ta"] + PLAN,
      ["LFT", "Hepatitis B surface antigen", "Hepatitis C antibody", "H. pylori stool antigen", "Stool occult blood", "FBC", "Abdominal ultrasound", "Upper GI endoscopy"],
      [("K21.9", "Gastro-oesophageal reflux"), ("K25.9", "Gastric ulcer"), ("K29.7", "Gastritis"), ("B18.1", "Chronic hepatitis B"),
       ("K74.6", "Liver cirrhosis"), ("K58.9", "Irritable bowel syndrome"), ("K59.0", "Constipation"), ("K92.2", "GI bleeding"), ("C22.0", "Liver cancer")]),

    T("endocrinology", "Diabetes and endocrine clinic", "Diabetes, thyroid and hormone disorders.",
      HISTORY + ["Diabetes type:c:Type 1/Type 2/Gestational/Other/Not diabetic", "Year diagnosed:n", "Thirst and frequent urination:yn",
                 "Hypoglycaemia episodes:yn", "Numbness or burning feet:yn", "Blurred vision:yn", "Heat or cold intolerance:yn", "Neck swelling:yn"]
      + BACKGROUND + ["Insulin:yn", "Home glucose monitoring:yn"] + VITALS + ["BMI:n:kg/m²:18.5-24.9", "Waist circumference:n:cm"]
      + ["# Examination", "Foot pulses:ta", "Foot monofilament sensation:c:Normal/Reduced/Absent", "Foot ulcer:yn", "Thyroid:ta", "Eyes (fundoscopy):ta",
         "# Results", "Fasting blood sugar:n:mmol/L:3.9-5.5", "HbA1c:n:%:4-5.6", "Creatinine:n:µmol/L:60-110", "Urine albumin:ta", "Lipid profile:ta",
         "TSH:n:mIU/L:0.4-4", "Free T4:n:pmol/L:10-22"] + PLAN,
      ["Fasting blood sugar", "HbA1c", "E/U/Cr", "Urine ACR", "Lipid profile", "TSH", "Free T4", "Fundoscopy"],
      [("E11.9", "Type 2 diabetes"), ("E10.9", "Type 1 diabetes"), ("E11.4", "Diabetic neuropathy"), ("E11.5", "Diabetic foot"),
       ("E05.9", "Hyperthyroidism"), ("E03.9", "Hypothyroidism"), ("E04.9", "Goitre"), ("E66.9", "Obesity"), ("E28.2", "Polycystic ovary syndrome")], 12),

    T("respiratory", "Chest (respiratory) clinic", "Asthma, COPD, TB and other lung conditions.",
      HISTORY + ["Cough:c:None/Dry/Productive", "Sputum colour", "Coughing blood:yn", "Wheeze:yn", "Breathlessness (MRC grade):c:1/2/3/4/5",
                 "Night sweats:yn", "Weight loss:yn", "TB contact:yn"]
      + BACKGROUND + ["Smoking (pack-years):n", "Biomass or occupational exposure:yn"] + VITALS
      + ["# Examination", "Chest shape and expansion:ta", "Percussion:ta", "Breath sounds:ta", "Added sounds:m:None/Wheeze/Crackles/Rub",
         "Clubbing:yn", "# Results", "Peak flow:n:L/min", "Spirometry FEV1/FVC:n:%:70-100", "Chest X-ray:ta", "Sputum GeneXpert:c:Not done/MTB not detected/MTB detected",
         "Sputum AFB:ta"] + PLAN,
      ["Chest X-ray", "Sputum GeneXpert", "Sputum AFB", "Spirometry", "Peak flow", "FBC", "HIV screening"],
      [("J45.9", "Asthma"), ("J44.9", "COPD"), ("A15.0", "Pulmonary tuberculosis"), ("J18.9", "Pneumonia"), ("J47", "Bronchiectasis"),
       ("J90", "Pleural effusion"), ("J84.9", "Interstitial lung disease"), ("C34.9", "Lung cancer")]),

    T("neurology", "Neurology clinic", "The brain, nerves and muscles: seizures, stroke, headache.",
      HISTORY + ["Headache:yn", "Seizures:yn", "Seizure frequency", "Weakness:side", "Numbness:yn", "Speech difficulty:yn", "Dizziness:yn", "Memory problems:yn"]
      + BACKGROUND + VITALS
      + ["# Examination", "Glasgow Coma Scale:n:/15:15-15", "Orientation:ta", "Cranial nerves:ta", "Power right arm:c:0/1/2/3/4/5", "Power left arm:c:0/1/2/3/4/5",
         "Power right leg:c:0/1/2/3/4/5", "Power left leg:c:0/1/2/3/4/5", "Tone:ta", "Reflexes:ta", "Plantar response:ta", "Sensation:ta",
         "Coordination and gait:ta", "# Results", "CT or MRI brain:ta", "EEG:ta", "Nerve conduction:ta"] + PLAN,
      ["CT brain", "MRI brain", "EEG", "FBC", "E/U/Cr", "Random blood sugar", "Lipid profile", "ECG"],
      [("G40.9", "Epilepsy"), ("I63.9", "Ischaemic stroke"), ("I61.9", "Haemorrhagic stroke"), ("G43.9", "Migraine"), ("G44.2", "Tension headache"),
       ("G20", "Parkinson's disease"), ("G62.9", "Peripheral neuropathy"), ("G35", "Multiple sclerosis"), ("F03", "Dementia")], 6),

    T("psychiatry", "Mental health clinic", "Mood, anxiety, psychosis and substance use.",
      HISTORY + ["Mood:c:Normal/Low/Elevated/Irritable", "Sleep:c:Normal/Poor/Excessive", "Appetite:c:Normal/Reduced/Increased",
                 "Suicidal thoughts:c:None/Passive/Active without plan/Active with plan", "Self-harm:yn", "Hallucinations:yn", "Substance use:m:None/Alcohol/Cannabis/Tramadol/Codeine/Other"]
      + BACKGROUND + ["Previous psychiatric admissions:yn"]
      + ["# Mental state examination", "Appearance and behaviour:ta", "Speech:ta", "Mood (patient's words)", "Affect:ta", "Thought form:ta",
         "Thought content:ta", "Perception:ta", "Cognition:ta", "Insight:c:Full/Partial/None", "Risk to self:c:Low/Medium/High", "Risk to others:c:Low/Medium/High",
         "# Scores", "PHQ-9:n:/27:0-4", "GAD-7:n:/21:0-4"] + PLAN,
      ["FBC", "Thyroid function", "E/U/Cr", "LFT", "Urine drug screen"],
      [("F32.9", "Depression"), ("F41.1", "Generalised anxiety"), ("F20.9", "Schizophrenia"), ("F31.9", "Bipolar disorder"),
       ("F10.2", "Alcohol dependence"), ("F12.2", "Cannabis dependence"), ("F43.1", "Post-traumatic stress"), ("F90.0", "ADHD")], 4),

    T("paediatrics", "Paediatric clinic", "Children: growth, development, illness and immunisation.",
      ["# History", "Presenting complaint:ta", "Duration", "History of presenting complaint:ta", "Fever:yn", "Cough:yn", "Diarrhoea:yn", "Vomiting:yn",
       "Feeding:c:Feeding well/Feeding poorly/Not feeding", "# Birth and development", "Gestation at birth:n:weeks:37-42", "Birth weight:n:kg:2.5-4",
       "Delivery:c:Vaginal/Caesarean/Assisted", "Neonatal problems:ta", "Milestones:c:Normal/Delayed", "Immunisation up to date:yn",
       "Feeding history:ta", "Past medical history:ta", "Drug allergies", "Family and social history:ta",
       "# Vital signs and growth", "Temperature:n:°C:36.1-37.5", "Pulse:n:bpm", "Respiratory rate:n:/min", "SpO2:n:%:95-100", "Weight:n:kg", "Height or length:n:cm",
       "Head circumference:n:cm", "MUAC:n:cm:12.5-30", "Weight-for-age:c:Normal/Moderately underweight/Severely underweight",
       "# Examination", "General (pallor, jaundice, dehydration):ta", "Dehydration:c:None/Some/Severe", "Chest:ta", "Cardiovascular:ta", "Abdomen:ta", "Nervous system:ta",
       "# Results", "Malaria parasite:c:Not done/Negative/Positive", "FBC:ta", "Urinalysis:ta"] + PLAN,
      ["FBC", "Malaria parasite", "Blood culture", "Urinalysis", "Stool microscopy", "Genotype", "Chest X-ray"],
      [("B54", "Malaria"), ("J18.9", "Pneumonia"), ("A09", "Gastroenteritis"), ("E44.0", "Moderate malnutrition"), ("E43", "Severe malnutrition"),
       ("D57.1", "Sickle cell disease"), ("J45.9", "Asthma"), ("L20.9", "Atopic eczema"), ("R62.0", "Delayed milestones"), ("N39.0", "Urinary tract infection")], 2),

    T("gynaecology", "Gynaecology clinic", "Periods, pelvic pain, fibroids, contraception and screening.",
      HISTORY + ["# Menstrual and obstetric history", "Last menstrual period:d", "Cycle length:n:days:21-35", "Days of bleeding:n:days:2-7",
                 "Heavy bleeding:yn", "Bleeding between periods:yn", "Bleeding after sex:yn", "Pelvic pain:s", "Vaginal discharge:yn", "Gravidity:n",
                 "Parity:n", "Contraception:c:None/Pills/Injectable/Implant/IUD/Condoms/Other", "Last cervical screening:d"]
      + BACKGROUND + VITALS
      + ["# Examination", "Breasts:ta", "Abdomen:ta", "Speculum examination:ta", "Bimanual examination:ta", "Uterine size (weeks):n:weeks",
         "# Results", "Pregnancy test:c:Not done/Negative/Positive", "Pelvic ultrasound:ta", "Haemoglobin:n:g/dL:12-16", "Cervical screening result:ta",
         "High vaginal swab:ta"] + PLAN,
      ["Pregnancy test", "Pelvic ultrasound", "FBC", "High vaginal swab", "Pap smear", "VIA", "Hormone profile"],
      [("D25.9", "Uterine fibroids"), ("N92.0", "Heavy menstrual bleeding"), ("N73.9", "Pelvic inflammatory disease"), ("N80.9", "Endometriosis"),
       ("N83.2", "Ovarian cyst"), ("N97.9", "Female infertility"), ("N95.1", "Menopause"), ("N76.0", "Vaginitis"), ("Z30.0", "Contraception advice")]),

    T("fertility", "Fertility clinic", "Couples trying to conceive: both partners, tests and treatment.",
      ["# The couple", "Years trying to conceive:n:years", "Infertility:c:Primary/Secondary", "Previous pregnancies:n", "Previous fertility treatment:ta",
       "# Female partner", "Age:n:years", "Last menstrual period:d", "Cycle:c:Regular/Irregular/Absent", "Cycle length:n:days:21-35", "Pelvic pain or painful periods:yn",
       "Previous pelvic infection or surgery:ta", "BMI:n:kg/m²:18.5-24.9", "Day 2 FSH:n:IU/L:3-10", "AMH:n:ng/mL:1-4", "Day 21 progesterone:n:nmol/L:30-100",
       "Prolactin:n:ng/mL:4-23", "Antral follicle count:n", "Tubes (HSG):c:Not done/Both patent/One blocked/Both blocked", "Pelvic ultrasound:ta",
       "# Male partner", "Age:n:years", "Semen volume:n:mL:1.5-6", "Sperm concentration:n:million/mL:15-200", "Progressive motility:n:%:32-100",
       "Normal forms:n:%:4-100", "Male history:ta"] + PLAN,
      ["Day 2 hormone profile", "AMH", "Day 21 progesterone", "Prolactin", "TSH", "HSG", "Pelvic ultrasound", "Semen analysis", "Hepatitis B", "HIV screening"],
      [("N97.9", "Female infertility"), ("N97.1", "Tubal factor infertility"), ("N97.0", "Anovulation"), ("E28.2", "Polycystic ovary syndrome"),
       ("N46", "Male infertility"), ("N80.9", "Endometriosis"), ("D25.9", "Fibroids")], 4),

    T("orthopaedics", "Orthopaedic clinic", "Bones, joints, fractures and the back.",
      HISTORY + ["Site", "Side:side", "Mechanism of injury:ta", "Pain score:s", "Swelling:yn", "Locking or giving way:yn", "Numbness or tingling:yn"]
      + BACKGROUND + VITALS
      + ["# Examination", "Look (swelling, deformity, wounds):ta", "Feel (tenderness, warmth):ta", "Move (range of motion):ta", "Special tests:ta",
         "Neurovascular status:c:Intact/Impaired", "Gait:ta", "Cast or splint:c:None/POP/Splint/Brace", "# Results", "X-ray:ta", "MRI or CT:ta"] + PLAN,
      ["X-ray", "MRI", "CT", "FBC", "ESR", "Uric acid", "Rheumatoid factor"],
      [("S52.5", "Distal radius fracture"), ("S72.0", "Fracture of neck of femur"), ("S82.2", "Tibial fracture"), ("M17.9", "Knee osteoarthritis"),
       ("M54.5", "Low back pain"), ("M51.2", "Disc prolapse"), ("M86.9", "Osteomyelitis"), ("M10.9", "Gout"), ("S83.5", "Knee ligament injury")], 2),

    T("ent", "ENT clinic", "Ear, nose and throat.",
      HISTORY + ["Ear pain:side", "Ear discharge:side", "Hearing loss:side", "Tinnitus:yn", "Vertigo:yn", "Nasal blockage:yn", "Nosebleeds:yn",
                 "Sneezing or itchy nose:yn", "Sore throat:yn", "Difficulty swallowing:yn", "Hoarseness:yn", "Snoring:yn"]
      + BACKGROUND + VITALS
      + ["# Examination", "Right ear (otoscopy):ta", "Left ear (otoscopy):ta", "Rinne and Weber:ta", "Nose (anterior rhinoscopy):ta",
         "Throat and tonsils:ta", "Tonsil size:c:0/1/2/3/4", "Neck:ta", "# Results", "Audiogram:ta", "Tympanogram:ta", "Postnasal space X-ray:ta"] + PLAN,
      ["Audiogram", "Tympanometry", "Postnasal space X-ray", "Sinus X-ray", "CT sinuses", "FBC"],
      [("H66.9", "Otitis media"), ("H60.9", "Otitis externa"), ("H61.2", "Impacted wax"), ("J32.9", "Chronic sinusitis"), ("J30.4", "Allergic rhinitis"),
       ("J35.0", "Chronic tonsillitis"), ("J35.2", "Adenoid hypertrophy"), ("H91.9", "Hearing loss"), ("R04.0", "Epistaxis"), ("T17.1", "Foreign body in nose")]),

    T("ophthalmology", "Eye clinic", "Vision, cataract, glaucoma and the eye.",
      HISTORY + ["Blurred vision:side", "Eye pain:side", "Redness:side", "Discharge:yn", "Itching:yn", "Floaters or flashes:yn", "Glasses:yn"]
      + BACKGROUND + ["Diabetes or hypertension:yn"]
      + ["# Examination", "Visual acuity right (unaided)", "Visual acuity left (unaided)", "Visual acuity right (pinhole)", "Visual acuity left (pinhole)",
         "Intraocular pressure right:n:mmHg:10-21", "Intraocular pressure left:n:mmHg:10-21", "Lids and conjunctiva:ta", "Cornea:ta", "Anterior chamber:ta",
         "Lens:c:Clear/Early cataract/Mature cataract/Pseudophakia", "Fundus right:ta", "Fundus left:ta", "Cup-disc ratio right:n::0-0.5", "Cup-disc ratio left:n::0-0.5",
         "# Refraction", "Right eye prescription", "Left eye prescription", "Near add"] + PLAN,
      ["Visual acuity", "Intraocular pressure", "Fundoscopy", "Visual field", "OCT", "Random blood sugar"],
      [("H25.9", "Age-related cataract"), ("H40.1", "Primary open-angle glaucoma"), ("H10.9", "Conjunctivitis"), ("H10.1", "Allergic conjunctivitis"),
       ("H52.1", "Myopia"), ("H52.4", "Presbyopia"), ("E11.3", "Diabetic retinopathy"), ("H11.0", "Pterygium"), ("H16.9", "Keratitis")], 6),

    T("dermatology", "Skin (dermatology) clinic", "Rashes, lesions, hair and nails.",
      HISTORY + ["Itching:s", "Site", "Spread:c:Localised/Spreading/Generalised", "Triggers:ta", "Treatments already tried (including bleaching creams):ta"]
      + BACKGROUND
      + ["# Examination", "Lesion type:m:Macule/Patch/Papule/Plaque/Vesicle/Bulla/Pustule/Nodule/Ulcer/Scale/Crust",
         "Colour:c:Hyperpigmented/Hypopigmented/Erythematous/Violaceous/Normal", "Distribution:ta", "Size:n:cm", "Hair:ta", "Nails:ta", "Mucous membranes:ta",
         "# Results", "Skin scraping (KOH):c:Not done/Negative/Positive", "Biopsy:ta"] + PLAN,
      ["Skin scraping (KOH)", "Skin biopsy", "FBC", "Random blood sugar", "HIV screening", "Fungal culture"],
      [("L20.9", "Atopic eczema"), ("L30.9", "Dermatitis"), ("B35.4", "Tinea corporis"), ("B36.0", "Pityriasis versicolor"), ("L40.9", "Psoriasis"),
       ("L70.0", "Acne"), ("L80", "Vitiligo"), ("B86", "Scabies"), ("L50.9", "Urticaria"), ("L91.0", "Keloid")], 4),

    T("dentistry", "Dental clinic", "Teeth, gums and the mouth.",
      ["# History", "Presenting complaint:ta", "Toothache:s", "Swelling:yn", "Bleeding gums:yn", "Sensitivity:yn", "Last dental visit:d",
       "Brushing:c:Twice daily/Once daily/Occasionally", "Past medical history:ta", "Drug allergies",
       "# Examination", "Extraoral:ta", "Teeth involved (FDI numbers)", "Caries:ta", "Missing teeth:ta", "Fillings and crowns:ta", "Gingival bleeding:yn",
       "Periodontal (BPE):ta", "Tooth mobility:yn", "Oral hygiene:c:Good/Fair/Poor", "Soft tissues:ta", "Occlusion:ta",
       "# Results", "Periapical X-ray:ta", "OPG:ta", "Vitality test:ta"] + PLAN,
      ["Periapical X-ray", "OPG", "Vitality test", "FBC", "Random blood sugar"],
      [("K02.9", "Dental caries"), ("K04.0", "Pulpitis"), ("K04.7", "Periapical abscess"), ("K05.1", "Gingivitis"), ("K05.3", "Periodontitis"),
       ("K01.1", "Impacted tooth"), ("K08.1", "Loss of teeth"), ("K03.6", "Deposits (calculus)")], 2),

    T("physiotherapy", "Physiotherapy clinic", "Assessment and treatment sessions for movement and pain.",
      ["# Assessment", "Referred by", "Reason for referral:ta", "Main problem:ta", "Pain score:s", "Pain pattern:c:Constant/Intermittent/On movement/At night",
       "Aggravating factors:ta", "Easing factors:ta", "Function affected:m:Walking/Stairs/Sitting/Standing/Lifting/Sleep/Work/Self-care",
       "Past medical history:ta", "Red flags:m:None/Weight loss/Night pain/Bladder or bowel change/Fever/Trauma",
       "# Examination", "Posture:ta", "Range of motion:ta", "Muscle power:ta", "Special tests:ta", "Gait and balance:ta", "Outcome measure:ta",
       "# Treatment", "Treatment given today:m:Exercise/Manual therapy/Electrotherapy/Heat or ice/Gait training/Education", "Home exercise programme:ta",
       "Goals:ta", "Session number:n", "Sessions planned:n", "Next session:d"],
      ["X-ray", "MRI"],
      [("M54.5", "Low back pain"), ("M54.2", "Neck pain"), ("M75.1", "Rotator cuff syndrome"), ("M17.9", "Knee osteoarthritis"), ("I69.3", "After stroke"),
       ("G80.9", "Cerebral palsy"), ("S93.4", "Ankle sprain"), ("Z96.6", "After joint replacement")], 1),

    T("oncology", "Oncology clinic", "Cancer: diagnosis, staging, treatment and support.",
      HISTORY + ["Cancer site", "Date of diagnosis:d", "Histology:ta", "Stage:c:I/II/III/IV/Not staged", "Performance status (ECOG):c:0/1/2/3/4",
                 "Treatment so far:m:Surgery/Chemotherapy/Radiotherapy/Hormone therapy/None", "Current regimen", "Cycle number:n", "Side effects:ta", "Pain score:s"]
      + BACKGROUND + VITALS + ["Body surface area:n:m²"]
      + ["# Examination", "General:ta", "Site examination:ta", "Lymph nodes:ta", "# Results", "FBC:ta", "Neutrophils:n:×10⁹/L:2-7.5", "LFT:ta", "E/U/Cr:ta",
         "Tumour markers:ta", "Imaging:ta"]
      + ["# Support", "Psychological support offered:yn", "Palliative care involved:yn"] + PLAN,
      ["FBC", "LFT", "E/U/Cr", "Tumour markers", "CT chest, abdomen and pelvis", "Biopsy", "Mammogram"],
      [("C50.9", "Breast cancer"), ("C53.9", "Cervical cancer"), ("C61", "Prostate cancer"), ("C18.9", "Colorectal cancer"), ("C22.0", "Liver cancer"),
       ("C34.9", "Lung cancer"), ("C85.9", "Lymphoma"), ("Z51.1", "Chemotherapy session")], 3),

    T("haematology", "Sickle cell and haematology clinic", "Sickle cell disease, anaemia and blood disorders.",
      HISTORY + ["Genotype:c:SS/SC/AS/AA/Not known", "Crises in the last year:n", "Last crisis:d", "Admissions in the last year:n", "Transfusions in the last year:n",
                 "Bone pain:s", "Leg ulcer:yn", "Priapism:yn", "Stroke history:yn", "On hydroxyurea:yn", "Folic acid and malaria prophylaxis:yn"]
      + BACKGROUND + VITALS
      + ["# Examination", "Pallor:c:None/Mild/Moderate/Severe", "Jaundice:yn", "Spleen:ta", "Liver:ta", "Chest:ta", "Hips and joints:ta",
         "# Results", "Haemoglobin:n:g/dL:11.5-16", "Packed cell volume:n:%:36-48", "White cells:n:×10⁹/L:4-11", "Platelets:n:×10⁹/L:150-400",
         "Reticulocytes:n:%:0.5-2.5", "HbF:n:%", "Transcranial Doppler:ta"] + PLAN,
      ["FBC", "Reticulocyte count", "Haemoglobin electrophoresis", "LFT", "E/U/Cr", "Urinalysis", "Transcranial Doppler", "Serum ferritin"],
      [("D57.0", "Sickle cell crisis"), ("D57.1", "Sickle cell disease"), ("D57.2", "Haemoglobin SC disease"), ("D50.9", "Iron deficiency anaemia"),
       ("D64.9", "Anaemia"), ("D69.6", "Thrombocytopenia"), ("C91.1", "Chronic lymphocytic leukaemia")], 3),

    T("family_medicine", "General practice clinic", "Any patient, any problem: the first doctor they see.",
      HISTORY + BACKGROUND + VITALS
      + ["# Examination", "General:ta", "Systems examined:ta", "# Prevention", "Blood pressure checked:yn", "Blood sugar checked:yn",
         "Immunisations reviewed:yn", "Cancer screening due:m:None/Cervical/Breast/Prostate/Colorectal", "Lifestyle advice given:yn"] + PLAN,
      ["FBC", "Malaria parasite", "Random blood sugar", "Urinalysis", "E/U/Cr", "Lipid profile", "HIV screening"],
      [("B54", "Malaria"), ("I10", "Hypertension"), ("E11.9", "Type 2 diabetes"), ("J06.9", "Upper respiratory infection"), ("A09", "Gastroenteritis"),
       ("N39.0", "Urinary tract infection"), ("M54.5", "Low back pain"), ("K29.7", "Gastritis"), ("R51", "Headache"), ("Z00.0", "General check-up")]),
]

TYPES = {"section", "text", "textarea", "number", "yes_no", "choice", "multi", "date", "scale", "side"}
_ALIAS = {"t": "text", "ta": "textarea", "n": "number", "yn": "yes_no", "c": "choice", "m": "multi", "d": "date", "s": "scale", "side": "side",
          "boolean": "yes_no", "select": "choice"}


def slug(label: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (label or "").lower()).strip("_")[:50] or "field"


def expand(short: List[str]) -> List[Dict[str, Any]]:
    out, seen = [], {}
    for item in short:
        if item.startswith("# "):
            label, kind, rest = item[2:].strip(), "section", []
        else:
            parts = item.split(":")
            label, kind, rest = parts[0].strip(), _ALIAS.get(parts[1], parts[1]) if len(parts) > 1 else "text", parts[2:]
        base = ("sec_" if kind == "section" else "") + slug(label)
        seen[base] = seen.get(base, 0) + 1
        f: Dict[str, Any] = {"key": base if seen[base] == 1 else f"{base}_{seen[base]}", "label": label, "type": kind}
        if kind in ("choice", "multi") and rest:
            f["options"] = [o for o in ":".join(rest).split("/") if o]
        if kind == "number":
            if rest and rest[0]:
                f["unit"] = rest[0]
            if len(rest) > 1 and "-" in rest[1]:
                lo, hi = rest[1].split("-", 1)
                f["normal_low"], f["normal_high"] = float(lo), float(hi)
        out.append(f)
    return out


def library() -> List[Dict[str, Any]]:
    return [{**t, "fields": expand(t["fields"])} for t in LIBRARY]


def get(key: str) -> Dict[str, Any] | None:
    return next((t for t in library() if t["key"] == key), None)
