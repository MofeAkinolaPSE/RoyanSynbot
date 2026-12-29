"""The report lines (parameters) the lab fills for a test - never an empty form (client walkthrough, 8 Dec 2026).

Every test gets its own lines: a culture gets macroscopy / microscopy / Gram stain / culture / sensitivity, a stool
analysis its macroscopy and microscopy, a glucose profile one line per point, a serology test Reactive / Non-reactive.

resolve(conn, test_name, catalog_id) tries, in order:
  1. the test's active result template (royan_lab_test_templates - set up by the lab, or built by migration 245/292)
  1b. the lines set below where Hope's history does not match what the test is (SET_LINES - the lab, 12 Dec 2026)
  2. the test's own Hope history (the parameters Hope recorded on its orders, same rule as migration 245), merged with
     the standard template below: Hope's lines, units and ranges are this lab's own and win when Hope recorded at
     least as many lines; when the standard template is fuller (Hope kept a culture as one "CULTURE" line) the
     standard lines are used, with Hope's unit and range wherever a line matches
  3. the standard template: an exact test name (STANDARD), else a keyword rule (RULES)
Each line: name, unit, reference_range, `options` for a dropdown, and `section` - the sub-heading it prints under.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

from src.fin.db import ex, q, q1

NEG = ["Negative", "Positive"]
REACTIVE = ["Non-reactive", "Reactive"]
DETECTED = ["Not detected", "Detected"]
SEEN = ["Not seen", "Seen"]
PRESENT = ["Absent", "Present"]
IMMUNE = ["Immune", "Non-immune", "Equivocal"]
SIR = ["Sensitive", "Intermediate", "Resistant"]
FEW = ["Nil", "Few", "Moderate", "Many"]
HPF = ["Nil", "0 - 2", "3 - 5", "6 - 10", "11 - 20", "21 - 50", "> 50", "Numerous"]
_DIP = ["Negative", "Trace", "+", "++", "+++", "++++"]
TITRE = ["1/20", "1/40", "1/80", "1/160", "1/320"]


def _l(name: str, unit: str = "", rng: str = "", options: Optional[List[str]] = None, section: str = "") -> Dict[str, Any]:
    d: Dict[str, Any] = {"name": name, "unit": unit or None, "reference_range": rng or None}
    if options:
        d["options"] = options
    if section:
        d["section"] = section
    return d


def _sec(section: str, lines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{**x, "section": section} for x in lines]


def _one(name: str, unit: str, rng: str) -> List[Dict[str, Any]]:
    return [_l(name, unit, rng)]


def _sero(name: str, ok: str = "Non-reactive", opts: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    """A qualitative test: one dropdown line, `ok` the normal answer."""
    return [_l(name, "", ok, opts or {"Non-reactive": REACTIVE, "Negative": NEG, "Not seen": SEEN}.get(ok, DETECTED))]


# ── Chemistry ──────────────────────────────────────────────────────────────────────────────────────────────────────
_EUCR = [_l("Sodium", "mmol/L", "135 - 150"), _l("Potassium", "mmol/L", "3.3 - 5.5"), _l("Bicarbonate", "mmol/L", "21 - 28"),
         _l("Chloride", "mmol/L", "94 - 110"), _l("Urea", "mg/dl", "10 - 50"), _l("Creatinine", "mg/dl", "0.4 - 1.5")]
_RFT = _EUCR + [_l("Uric acid", "mg/dl", "2.4 - 7.0"), _l("Calcium", "mg/dl", "8.1 - 10.4"),
                _l("Phosphorus", "mg/dl", "2.5 - 4.5"), _l("eGFR", "mL/min/1.73m²", "> 90")]
_LFT = [_l("Total bilirubin", "mg/dl", "0.2 - 1.2"), _l("Direct bilirubin", "mg/dl", "0.0 - 0.3"),
        _l("Indirect bilirubin", "mg/dl", "0.2 - 0.9"),
        _l("AST (SGOT)", "U/L", "0 - 40"), _l("ALT (SGPT)", "U/L", "0 - 41"), _l("Alkaline phosphatase (ALP)", "U/L", "40 - 129"),
        _l("Gamma GT (GGT)", "U/L", "8 - 61"),
        _l("Total protein", "g/dl", "6.0 - 8.3"), _l("Albumin", "g/dl", "3.5 - 5.2"), _l("Globulin", "g/dl", "2.0 - 3.5")]
# mmol/L - the units this lab used for cholesterol on Hope
_LIPID = [_l("Total cholesterol", "mmol/L", "< 5.2"), _l("Triglycerides", "mmol/L", "< 1.7"),
          _l("HDL cholesterol", "mmol/L", "> 1.0"), _l("LDL cholesterol", "mmol/L", "< 3.4"),
          _l("VLDL cholesterol", "mmol/L", "0.1 - 0.8"), _l("Total cholesterol / HDL ratio", "", "< 5.0")]
_TFT = [_l("TSH", "mIU/L", "0.4 - 4.0"), _l("Free T3 (FT3)", "pmol/L", "3.1 - 6.8"), _l("Free T4 (FT4)", "pmol/L", "12 - 22")]
_ABG = [_l("pH", "", "7.35 - 7.45"), _l("pCO2", "mmHg", "35 - 45"), _l("pO2", "mmHg", "80 - 100"),
        _l("Bicarbonate (HCO3)", "mmol/L", "22 - 26"), _l("Base excess", "mmol/L", "-2 to +2"),
        _l("Oxygen saturation (SaO2)", "%", "95 - 100"), _l("Lactate", "mmol/L", "0.5 - 2.2"), _l("FiO2", "%", "")]
_COAG = [_l("Prothrombin time (patient)", "secs", "11 - 16"), _l("Prothrombin time (control)", "secs", ""),
         _l("INR", "", "0.8 - 1.2")]
_PTT = [_l("APTT (patient)", "secs", "25 - 35"), _l("APTT (control)", "secs", ""), _l("APTT ratio", "", "0.8 - 1.2")]


def _points(*names: str) -> List[Dict[str, Any]]:
    """A glucose profile: one line per point."""
    def rng(n: str) -> str:
        return "70 - 110" if n.startswith("Fasting") else "< 140" if n.startswith("2 hrs") else "70 - 130" if n.startswith("Pre") \
            else "100 - 140" if n.startswith("Bed") else "70 - 140"
    return [_l(n, "mg/dl", rng(n)) for n in names]


# ── Haematology ────────────────────────────────────────────────────────────────────────────────────────────────────
_FBC = [_l("Haemoglobin (Hb)", "g/dl", "11.5 - 16.5"), _l("PCV / Haematocrit", "%", "35 - 50"),
        _l("Red blood cells (RBC)", "x10^12/L", "3.8 - 5.8"), _l("MCV", "fL", "76 - 96"), _l("MCH", "pg", "27 - 32"),
        _l("MCHC", "g/dl", "30 - 35"), _l("RDW", "%", "11.5 - 14.5"),
        _l("White blood cells (WBC)", "x10^9/L", "4.0 - 11.0"), _l("Neutrophils", "%", "40 - 75"),
        _l("Lymphocytes", "%", "20 - 45"), _l("Monocytes", "%", "2 - 10"), _l("Eosinophils", "%", "1 - 6"),
        _l("Basophils", "%", "0 - 1"), _l("Platelets", "x10^9/L", "150 - 400"), _l("MPV", "fL", "7.5 - 11.5"),
        _l("Blood film comment", "", "")]
_MP = [_l("Malaria parasite (MP)", "", "Not seen", ["Not seen", "Seen +", "Seen ++", "Seen +++", "Seen ++++"]),
       _l("Species", "", "", ["P. falciparum", "P. vivax", "P. malariae", "P. ovale", "Mixed"]),
       _l("Parasite density", "parasites/µL", "")]
_GROUPS = ["A Rh D positive", "A Rh D negative", "B Rh D positive", "B Rh D negative",
           "AB Rh D positive", "AB Rh D negative", "O Rh D positive", "O Rh D negative"]
_BLOOD_GROUP = [_l("Blood group", "", "", _GROUPS)]
_GENOTYPE = [_l("Haemoglobin genotype", "", "", ["AA", "AS", "AC", "SS", "SC", "CC"])]
_XMATCH = [_l("Patient blood group", "", "", _GROUPS), _l("Crossmatch", "", "Compatible", ["Compatible", "Incompatible"]),
           _l("Donor unit / bag number", "", ""), _l("Donor blood group", "", "", _GROUPS),
           _l("Units issued", "", ""), _l("Expiry date of unit", "", "")]
_COOMBS = ["Negative", "Positive +", "Positive ++", "Positive +++", "Positive ++++"]

# ── Urine ──────────────────────────────────────────────────────────────────────────────────────────────────────────
# Same lines and order as Hope's urinalysis screen (client walkthrough, 8 Dec 2026)
_COLOURS = ["Pale yellow", "Yellow", "Straw", "Amber", "Dark yellow", "Orange", "Red", "Brown", "Colourless"]
_URINE = [_l("Colour", "", "Yellow", _COLOURS),
          _l("Turbidity/Clarity", "", "Clear", ["Clear", "Slightly turbid", "Turbid", "Very turbid"]),
          _l("pH", "", "5.0 - 8.0", ["5.0", "5.5", "6.0", "6.5", "7.0", "7.5", "8.0", "8.5", "9.0"]),
          _l("Urobilinogen", "", "Normal", ["Normal", "+", "++", "+++"]),
          _l("Protein", "", "Negative", _DIP),
          _l("Specific gravity", "", "1.005 - 1.030", ["1.000", "1.005", "1.010", "1.015", "1.020", "1.025", "1.030"]),
          _l("Blood", "", "Negative", _DIP + ["Non-haemolysed trace", "Haemolysed trace"]),
          _l("Glucose", "", "Negative", _DIP),
          _l("Nitrites", "", "Negative", NEG),
          _l("Leukocytes", "", "Negative", _DIP),
          _l("Bilirubin", "", "Negative", _DIP),
          _l("Ascorbic acid", "", "Negative", _DIP),
          _l("Ketone", "", "Negative", _DIP)]


def _u24(analyte: str, conc_unit: str, out_unit: str, out_rng: str) -> List[Dict[str, Any]]:
    """A 24-hour urine test: the volume, the concentration, the 24-hour output."""
    return [_l("Urine volume (24 hrs)", "mL", "800 - 2000"), _l(f"Urine {analyte} (concentration)", conc_unit, ""),
            _l(f"Urine {analyte} (24 hrs)", out_unit, out_rng)]


# ── Microbiology ───────────────────────────────────────────────────────────────────────────────────────────────────
ORGANISMS = ["No organism isolated", "Staphylococcus aureus", "Coagulase-negative staphylococci", "Streptococcus pyogenes",
             "Streptococcus pneumoniae", "Streptococcus agalactiae (Group B)", "Enterococcus faecalis", "Escherichia coli",
             "Klebsiella pneumoniae", "Klebsiella oxytoca", "Proteus mirabilis", "Pseudomonas aeruginosa", "Enterobacter spp.",
             "Citrobacter spp.", "Acinetobacter spp.", "Salmonella typhi", "Salmonella spp.", "Shigella spp.",
             "Neisseria gonorrhoeae", "Haemophilus influenzae", "Candida albicans", "Candida spp.", "Mixed growth"]
ANTIBIOTICS = ["Amoxicillin-clavulanate (Augmentin)", "Ampicillin", "Cloxacillin", "Ceftriaxone", "Cefuroxime", "Cefixime",
               "Cefotaxime", "Ceftazidime", "Cefepime", "Ciprofloxacin", "Levofloxacin", "Ofloxacin", "Gentamicin", "Amikacin",
               "Azithromycin", "Erythromycin", "Clindamycin", "Doxycycline", "Cotrimoxazole", "Nitrofurantoin",
               "Nalidixic acid", "Piperacillin-tazobactam", "Meropenem", "Imipenem", "Vancomycin", "Linezolid",
               "Fluconazole", "Nystatin"]
_APPEAR = ["Clear", "Cloudy", "Turbid", "Purulent", "Mucoid", "Mucopurulent", "Bloodstained", "Watery"]
_GRAM = ["No organism seen", "Gram positive cocci in clusters", "Gram positive cocci in chains", "Gram positive diplococci",
         "Gram negative bacilli", "Gram positive bacilli", "Gram negative diplococci", "Gram negative coccobacilli",
         "Yeast cells", "Mixed organisms"]
_GRAM_LINES = _sec("Gram stain", [_l("Gram stain", "", "", _GRAM)])
_CULTURE_LINES = _sec("Culture", [
    _l("Culture", "", "No growth", ["No growth after 48 hrs incubation", "Growth", "Mixed growth (likely contaminants)",
                                    "Normal flora", "Scanty growth"]),
    _l("Organism isolated", "", "", ORGANISMS), _l("Second organism isolated", "", "", ORGANISMS)])
_SENS_LINES = _sec("Antibiotic sensitivity", [_l(a, "", "", SIR) for a in ANTIBIOTICS])
_MICRO = [_l("Pus cells", "/HPF", "0 - 5", HPF), _l("Red blood cells", "/HPF", "0 - 2", HPF),
          _l("Epithelial cells", "", "Few", FEW), _l("Yeast cells", "", "Not seen", SEEN)]


def _culture(macro: List[Dict[str, Any]], micro: List[Dict[str, Any]], culture: Optional[List[Dict[str, Any]]] = None):
    return _sec("Macroscopy", macro) + _sec("Microscopy", micro) + _GRAM_LINES + (culture or _CULTURE_LINES) + _SENS_LINES


_MCS = _culture([_l("Specimen", "", "", ["Wound swab", "Ear swab", "Eye swab", "Throat swab", "Nasal swab", "Pus",
                                         "Aspirate", "Fluid", "Nipple discharge", "Tissue", "Catheter tip", "Other"]),
                 _l("Appearance", "", "", _APPEAR)], _MICRO)
_URINE_MCS = _culture([_l("Appearance", "", "Clear", ["Clear", "Slightly turbid", "Turbid", "Very turbid", "Bloodstained"]),
                       _l("Colour", "", "Yellow", _COLOURS)],
                      _MICRO + [_l("Casts", "", "Nil", ["Nil", "Hyaline casts", "Granular casts", "Red cell casts", "White cell casts"]),
                                _l("Crystals", "", "Nil", ["Nil", "Calcium oxalate", "Uric acid", "Triple phosphate",
                                                           "Amorphous urates", "Amorphous phosphates"]),
                                _l("Bacteria", "", "Nil", FEW), _l("Trichomonas vaginalis", "", "Not seen", SEEN),
                                _l("Ova of Schistosoma haematobium", "", "Not seen", SEEN)],
                      _CULTURE_LINES + _sec("Culture", [_l("Colony count", "cfu/mL", "< 10^4", ["< 10^4", "10^4", "10^5", "> 10^5"])]))
_HVS = _culture([_l("Specimen", "", "", ["High vaginal swab", "Endocervical swab", "Urethral swab"]),
                 _l("Appearance", "", "", ["Mucoid", "Whitish", "Curdy", "Greenish", "Frothy", "Bloodstained", "Purulent"])],
                _MICRO + [_l("Trichomonas vaginalis", "", "Not seen", SEEN), _l("Clue cells", "", "Not seen", SEEN)])
_SPUTUM = _culture([_l("Appearance", "", "", ["Salivary", "Mucoid", "Mucopurulent", "Purulent", "Bloodstained"])],
                   [_l("Pus cells", "/HPF", "", HPF), _l("Epithelial cells", "", "", FEW),
                    _l("AFB (Ziehl-Neelsen)", "", "No AFB seen", ["No AFB seen", "Scanty", "1+", "2+", "3+"])])
_SEMEN_MCS = _culture([_l("Appearance", "", "Greyish-white", ["Greyish-white", "Yellowish", "Bloodstained", "Clear"])],
                      [_l("Pus cells", "/HPF", "0 - 5", HPF), _l("Red blood cells", "/HPF", "Nil", HPF),
                       _l("Epithelial cells", "", "Few", FEW)])
_BLOOD_CULTURE = _GRAM_LINES + _sec("Culture", [
    _l("Culture", "", "No growth", ["No growth after 7 days incubation", "Growth", "Growth - probable contaminant"]),
    _l("Time to positivity", "hrs", ""), _l("Organism isolated", "", "", ORGANISMS)]) + _SENS_LINES
_CSF = (_sec("Macroscopy", [_l("Appearance", "", "Clear", ["Clear", "Turbid", "Bloodstained", "Xanthochromic", "Cloudy"])])
        + _sec("Cell count", [_l("White cell count", "cells/mm³", "0 - 5"), _l("Neutrophils", "%", ""),
                              _l("Lymphocytes", "%", ""), _l("Red cell count", "cells/mm³", "0")])
        + _sec("Chemistry", [_l("CSF glucose", "mg/dl", "40 - 70"), _l("CSF protein", "mg/dl", "15 - 45")])
        + _sec("Microscopy", [_l("India ink (Cryptococcus)", "", "Not seen", SEEN)])
        + _GRAM_LINES + _CULTURE_LINES + _SENS_LINES)
_STOOL_ANALYSIS = (
    _sec("Macroscopy", [_l("Colour", "", "Brown", ["Brown", "Yellow", "Green", "Black", "Clay / pale", "Red"]),
                        _l("Consistency", "", "Formed", ["Formed", "Semi-formed", "Loose", "Watery", "Hard"]),
                        _l("Mucus", "", "Absent", PRESENT), _l("Blood", "", "Absent", PRESENT),
                        _l("Adult worm", "", "Not seen", ["Not seen", "Ascaris lumbricoides", "Taenia segment", "Enterobius vermicularis"])])
    + _sec("Microscopy", [_l("Ova", "", "Not seen", ["Not seen", "Ascaris lumbricoides", "Hookworm", "Trichuris trichiura",
                                                       "Taenia spp.", "Schistosoma mansoni", "Enterobius vermicularis"]),
                          _l("Cysts", "", "Not seen", ["Not seen", "Entamoeba histolytica", "Entamoeba coli", "Giardia lamblia"]),
                          _l("Trophozoites", "", "Not seen", ["Not seen", "Entamoeba histolytica", "Giardia lamblia"]),
                          _l("Larvae", "", "Not seen", ["Not seen", "Strongyloides stercoralis"]),
                          _l("Pus cells", "/HPF", "Nil", HPF), _l("Red blood cells", "/HPF", "Nil", HPF),
                          _l("Yeast cells", "", "Not seen", SEEN)])
    + _sec("Chemistry", [_l("Occult blood", "", "Negative", NEG)]))
_STOOL_MCS = _STOOL_ANALYSIS + _sec("Culture", [
    _l("Culture", "", "No pathogen isolated", ["No Salmonella or Shigella isolated", "Growth"]),
    _l("Organism isolated", "", "", ORGANISMS)]) + _SENS_LINES
_SEMEN_ANALYSIS = (
    _sec("Collection", [_l("Period of abstinence", "days", "2 - 7"), _l("Time produced", "", ""), _l("Time examined", "", "")])
    + _sec("Macroscopy", [_l("Volume", "mL", ">= 1.5"), _l("Appearance", "", "Greyish-white", ["Greyish-white", "Yellowish", "Bloodstained", "Clear"]),
                          _l("Liquefaction time", "mins", "< 60"), _l("Viscosity", "", "Normal", ["Normal", "Increased"]),
                          _l("pH", "", ">= 7.2")])
    + _sec("Microscopy", [_l("Sperm concentration", "million/mL", ">= 15"), _l("Total sperm count", "million/ejaculate", ">= 39"),
                          _l("Total motility", "%", ">= 40"), _l("Progressive motility", "%", ">= 32"),
                          _l("Non-progressive motility", "%", ""), _l("Immotile", "%", ""),
                          _l("Normal morphology", "%", ">= 4"), _l("Vitality (live sperm)", "%", ">= 58"),
                          _l("Pus cells", "/HPF", "0 - 5", HPF), _l("Agglutination", "", "Absent", PRESENT)]))
_AFB = [_l("Specimen", "", "", ["Sputum - spot", "Sputum - early morning", "Gastric aspirate", "Fluid", "Tissue", "Blood"]),
        _l("AFB (Ziehl-Neelsen)", "", "No AFB seen", ["No AFB seen", "Scanty", "1+", "2+", "3+"])]
_XPERT = [_l("MTB", "", "MTB not detected", ["MTB not detected", "MTB detected - very low", "MTB detected - low",
                                             "MTB detected - medium", "MTB detected - high", "Invalid / error"]),
          _l("Rifampicin resistance", "", "Not detected", ["Not detected", "Detected", "Indeterminate"])]
_CYTO = [_l("Specimen", "", ""), _l("Macroscopy", "", ""), _l("Microscopy", "", ""), _l("Conclusion", "", "")]
_FLUID_TYPES = ["Ascitic", "Pleural", "Peritoneal", "Synovial", "Pericardial", "CSF", "Drain", "Other"]


def _fluid(analyte: str, unit: str) -> List[Dict[str, Any]]:
    return [_l("Fluid type", "", "", _FLUID_TYPES), _l("Appearance", "", "", _APPEAR), _l(f"Fluid {analyte}", unit, "")]


# normalised test name (letters and digits only) -> lines
STANDARD: List[Tuple[Tuple[str, ...], List[Dict[str, Any]]]] = [
    (("ELECTROLYTESUREACREATININE", "EUCR", "EUCRE", "ELECTROLYTESUREAANDCREATININE", "UECR", "EUC"), _EUCR),
    (("ELECTROLYTES", "SERUMELECTROLYTES"), _EUCR[:4]),
    (("FBCMP", "FULLBLOODCOUNTMP", "FBCANDMP"), _FBC + _MP),
    (("FBC", "FULLBLOODCOUNT", "CBC", "COMPLETEBLOODCOUNT"), _FBC),
    (("URINALYSIS", "URINEANALYSIS", "URINALYSISDIPSTICK"), _URINE),
    (("FBS", "FASTINGBLOODSUGAR", "FASTINGBLOODGLUCOSE"), _one("Fasting blood sugar", "mg/dl", "70 - 110")),
    (("RBS", "RANDOMBLOODSUGAR", "RANDOMBLOODGLUCOSE"), _one("Random blood sugar", "mg/dl", "70 - 140")),
    (("ESR", "ERYTHROCYTESEDIMENTATIONRATE"), _one("ESR (Westergren)", "mm/hr", "0 - 20")),
    (("PCV", "PACKEDCELLVOLUME", "PACKEDCELLVOLUMEPCV"), _one("PCV", "%", "35 - 50")),
    (("HB", "HBHEAMOGLOBIN", "HAEMOGLOBIN", "HEMOGLOBIN"), _one("Haemoglobin (Hb)", "g/dl", "11.5 - 16.5")),
]

# (keyword pattern, lines) - the first match wins, so the specific rules come before the general ones. The pattern is
# matched against the test name in capitals with every run of other characters turned into one space (" EAR SWAB M C S ").
_R = re.compile
_H24 = r"(24 ?HRS?|24HR)"
RULES: List[Tuple[Any, List[Dict[str, Any]]]] = [
    # microbiology - the specific specimens first
    (_R(r"\bURINE\b.*\b(M ?C ?S|CULTURE)\b|\bMSU\b|\bCSU\b|CATHETER SPECIMEN|URINE MICROSCOPY"), _URINE_MCS),
    (_R(r"URINALYSIS.*MICROSCOPY|URINE ANALYSIS.*MICROSCOPY"), _URINE + _sec("Microscopy", _URINE_MCS[2:11])),
    (_R(r"STOOL (M ?C ?S|CULTURE)"), _STOOL_MCS),
    (_R(r"STOOL (ANALYSIS|MICROSCOPY|ROUTINE)|\bSTOOL\b"), _STOOL_ANALYSIS),
    (_R(r"FRUCTOSE"), _sero("Seminal fructose", "Present", PRESENT)),
    (_R(r"(SEMINAL FLUID ANALYSIS|\bSFA\b).*\bM ?C ?S\b"), _SEMEN_ANALYSIS + _GRAM_LINES + _CULTURE_LINES + _SENS_LINES),
    (_R(r"SEMINAL FLUID ANALYSIS|SEMEN ANALYSIS|SPERM COUNT|SEMINAL ANALYSIS"), _SEMEN_ANALYSIS),
    (_R(r"SEMEN (M ?C ?S|CULTURE)|SEMINAL FLUID (M ?C ?S|CULTURE)"), _SEMEN_MCS),
    (_R(r"\bHVS\b|HIGH VAGINAL|ENDOCERVICAL|URETHRAL SWAB|VAGINAL SWAB"), _HVS),
    (_R(r"BLOOD CULTURE"), _BLOOD_CULTURE),
    (_R(r"SPUTUM (M ?C ?S|CULTURE)"), _SPUTUM),
    (_R(r"GENE ?XPERT"), _XPERT),
    (_R(r"\bAFB\b|ACID FAST|ZIEHL"), _AFB),
    (_R(r"CYTOLOGY|TISSUE CULTURE|HISTOLOGY|PAP SMEAR"), _CYTO),
    (_R(r"\bM ?C ?S\b|CULTURE AND SENSITIVITY|\bSWAB\b|\bASPIRATE\b|\bPUS\b"), _MCS),
    (_R(r"GRAM STAIN"), _GRAM_LINES),
    # glucose profiles
    (_R(r"EIGHT POINT|\b8 POINT"), _points("Fasting (pre-breakfast)", "2 hrs after breakfast", "Pre-lunch", "2 hrs after lunch",
                                           "Pre-dinner", "2 hrs after dinner", "12 midnight", "3 am")),
    (_R(r"SIX POINT|\b6 POINT"), _points("Fasting (pre-breakfast)", "2 hrs after breakfast", "Pre-lunch", "2 hrs after lunch",
                                         "Pre-dinner", "2 hrs after dinner")),
    (_R(r"FIVE POINT|\b5 POINT"), _points("Fasting (pre-breakfast)", "2 hrs after breakfast", "2 hrs after lunch",
                                          "2 hrs after dinner", "Bedtime")),
    (_R(r"FOUR POINT|\b4 POINT"), _points("Fasting (pre-breakfast)", "2 hrs after breakfast", "2 hrs after lunch", "2 hrs after dinner")),
    (_R(r"\bOGTT\b|GLUCOSE TOLERANCE"), _points("Fasting", "1 hr after glucose load", "2 hrs after glucose load")),
    (_R(r"POST PRANDIAL"), _one("2 hrs post-prandial blood sugar", "mg/dl", "< 140")),
    (_R(r"GLUCOSE (PRE|POST)|BLOOD SUGAR"), _one("Blood sugar", "mg/dl", "70 - 140")),
    # urine chemistry (before the plain analytes)
    (_R(_H24 + r".*PROTEIN|PROTEIN.*24"), _u24("protein", "mg/dl", "mg/24 hrs", "< 150")),
    (_R(r"\bURI\w* .*CALCIUM.*CREATININE RATIO"), [_l("Urine calcium", "mg/dl", ""), _l("Urine creatinine", "mg/dl", ""),
                                                   _l("Calcium / creatinine ratio", "", "< 0.2")]),
    (_R(_H24 + r".*CALCIUM|CALCIUM.*24"), _u24("calcium", "mg/dl", "mg/24 hrs", "100 - 300")),
    (_R(r"CREATININE CLEARANCE"), [_l("Urine volume (24 hrs)", "mL", "800 - 2000"), _l("Urine creatinine", "mg/dl", ""),
                                   _l("Serum creatinine", "mg/dl", "0.4 - 1.5"), _l("Creatinine clearance", "mL/min", "90 - 140")]),
    (_R(_H24 + r".*CREATININE|CREATININE.*24"), _u24("creatinine", "mg/dl", "g/24 hrs", "0.8 - 2.0")),
    (_R(_H24 + r".*GLUCOSE|GLUCOSE.*24"), _u24("glucose", "mg/dl", "mg/24 hrs", "< 500")),
    (_R(_H24 + r".*MAGNESIUM|MAGNESIUM.*24"), _u24("magnesium", "mg/dl", "mg/24 hrs", "73 - 122")),
    (_R(_H24 + r".*PHOSPH|PHOSPH.*24"), _u24("phosphorus", "mg/dl", "g/24 hrs", "0.4 - 1.3")),
    (_R(_H24 + r".*POTASSIUM|POTASSIUM.*24"), _u24("potassium", "mmol/L", "mmol/24 hrs", "25 - 125")),
    (_R(_H24 + r".*SODIUM|SODIUM.*24"), _u24("sodium", "mmol/L", "mmol/24 hrs", "40 - 220")),
    (_R(_H24 + r".*UREA|UREA.*24"), _u24("urea", "g/L", "g/24 hrs", "12 - 20")),
    (_R(_H24 + r".*URIC|URIC.*24"), _u24("uric acid", "mg/dl", "mg/24 hrs", "250 - 750")),
    (_R(r"CORTISOL.*URINE|URINE.*CORTISOL"), _u24("free cortisol", "µg/dl", "µg/24 hrs", "10 - 100")),
    (_R(r"VANILLYLMANDELIC|\bVMA\b"), _u24("VMA", "mg/L", "mg/24 hrs", "< 6.8")),
    (_R(r"\bURI\w* ELECTROLYTES"), [_l("Urine sodium", "mmol/L", ""), _l("Urine potassium", "mmol/L", ""),
                                    _l("Urine chloride", "mmol/L", "")]),
    (_R(r"\bFENA\b|FRACTIONAL EXCRETION"), [_l("Serum sodium", "mmol/L", "135 - 150"), _l("Urine sodium", "mmol/L", ""),
                                            _l("Serum creatinine", "mg/dl", "0.4 - 1.5"), _l("Urine creatinine", "mg/dl", ""),
                                            _l("FENa", "%", "< 1")]),
    (_R(r"\bURI\w* (BUN|UREA)"), _one("Urine urea nitrogen", "mg/dl", "")),
    (_R(r"\bURI\w* CALCIUM|URINE CALCIUM"), _one("Urine calcium", "mg/dl", "")),
    (_R(r"\bURI\w* CHLORIDE"), _one("Urine chloride", "mmol/L", "")),
    (_R(r"\bURI\w* CREATININE"), _one("Urine creatinine", "mg/dl", "")),
    (_R(r"\bURI\w* GLUCOSE"), _one("Urine glucose", "mg/dl", "")),
    (_R(r"\bURI\w* POTASSIUM"), _one("Urine potassium", "mmol/L", "")),
    (_R(r"\bURI\w* PROTEIN"), [_l("Urine protein", "mg/dl", ""), _l("Urine creatinine", "mg/dl", ""),
                               _l("Protein / creatinine ratio", "mg/mg", "< 0.2")]),
    (_R(r"\bURI\w* SODIUM"), _one("Urine sodium", "mmol/L", "")),
    (_R(r"\bURINARY URIC|\bURINE URIC"), _one("Urine uric acid", "mg/dl", "")),
    (_R(r"BENCE JONES"), _sero("Bence Jones protein", "Negative")),
    # body fluids
    (_R(r"ALBUMIN FLUID"), _fluid("albumin", "g/dl")), (_R(r"AMYLASE FLUID"), _fluid("amylase", "U/L")),
    (_R(r"CHOLESTEROL FLUID"), _fluid("cholesterol", "mg/dl")), (_R(r"CREATININE FLUID"), _fluid("creatinine", "mg/dl")),
    (_R(r"LDH FLUID"), _fluid("LDH", "U/L")), (_R(r"LIPASE FLUID"), _fluid("lipase", "U/L")),
    (_R(r"PROTEIN FLUID"), _fluid("protein", "g/dl")), (_R(r"TRIGLYCERIDES FLUID"), _fluid("triglycerides", "mg/dl")),
    (_R(r"UREA FLUID"), _fluid("urea", "mg/dl")),
    # chemistry panels
    (_R(r"RENAL FUNCTION|KIDNEY FUNCTION|\bRFT\b|\bKFT\b"), _RFT),
    (_R(r"LIVER FUNCTION|\bLFT\b"), _LFT),
    (_R(r"PHOSPHOLIPID"), [_l("Anti-phospholipid IgG", "GPL U/mL", "< 12"), _l("Anti-phospholipid IgM", "MPL U/mL", "< 12")]),
    (_R(r"\bLIPID"), _LIPID),
    (_R(r"THYROID FUNCTION|\bTFTS?\b|\bT F T( S)?\b"), _TFT),
    (_R(r"BLOOD GAS|\bABG\b"), _ABG),
    (_R(r"PROTHROMBIN TIME|\bPT INR\b|\bINR\b|CLOTTING PROFILE|COAGULATION"), _COAG + _PTT),
    (_R(r"PARTIAL THROMBOPLASTIN|\bAPTT\b|\bPTT\b"), _PTT),
    (_R(r"HDL CHOLESTEROL"), [_LIPID[2]]), (_R(r"LDL CHOLESTEROL"), [_LIPID[3]]),
    (_R(r"ELECTROLYTES?.*UREA|\bE U CR\b"), _EUCR),
    (_R(r"HBA1C|GLYCOSYLATED"), _one("HbA1c", "%", "4.0 - 6.0")),
    # haematology
    (_R(r"BLOOD FILM|PERIPHERAL FILM"), _sec("Blood film", [_l("Red blood cells", "", ""), _l("White blood cells", "", ""),
                                                          _l("Platelets", "", ""), _l("Haemoparasites", "", "Not seen", SEEN),
                                                          _l("Conclusion", "", "")])),
    (_R(r"FULL BLOOD COUNT|\bFBC\b|\bCBC\b"), _FBC),
    (_R(r"CROSS ?MATCH|\bX ?MATCH|PINT OF|FOR TRANSFUSION"), _XMATCH),
    (_R(r"GENOTYPE"), _GENOTYPE),
    (_R(r"BLOOD GROUP|\bABO\b"), _BLOOD_GROUP),
    (_R(r"MALARIA RAPID|MALARIA RDT|\bMRDT\b"), [_l("Malaria RDT (P. falciparum)", "", "Negative", NEG),
                                                 _l("Malaria RDT (Pan / other species)", "", "Negative", NEG)]),
    (_R(r"MALARIA|\bMP\b|THICK FILM|THIN FILM"), _MP),
    (_R(r"MICROFILARIA"), _sero("Microfilaria", "Not seen")),
    (_R(r"\bDIRECT COOMB|\bDCT\b|\bDAT\b"), _sero("Direct Coombs test", "Negative", _COOMBS)),
    (_R(r"INDIRECT COOMB|\bICT\b|\bIAT\b"), _sero("Indirect Coombs test", "Negative", _COOMBS)),
    (_R(r"SICKLING"), _sero("Sickling test", "Negative")),
    (_R(r"G6PD"), _sero("G6PD", "Normal", ["Normal", "Partially deficient", "Deficient"])),
    (_R(r"RETICULOCYTE"), _one("Reticulocyte count", "%", "0.5 - 2.5")),
    (_R(r"\bESR\b"), _one("ESR (Westergren)", "mm/hr", "0 - 20")),
    (_R(r"PLATELET COUNT"), _one("Platelet count", "x10^9/L", "150 - 400")),
    (_R(r"WBC COUNT|WHITE (BLOOD )?CELL COUNT"), _FBC[7:13]),
    (_R(r"BLEEDING TIME"), _one("Bleeding time", "mins", "2 - 9")), (_R(r"CLOTTING TIME"), _one("Clotting time", "mins", "3 - 14")),
    (_R(r"\bCD4\b"), [_l("CD4 count", "cells/µL", "500 - 1500"), _l("CD4 %", "%", "")]),
    # serology / immunology
    (_R(r"WESTERN BLOT"), _sero("HIV 1 & 2 (Western blot)", "Negative", ["Negative", "Positive", "Indeterminate"])),
    (_R(r"\bP24\b"), _sero("HIV p24 antigen / antibody")),
    (_R(r"\bHIV\b|RETROVIRAL|\bRVS\b"), _sero("HIV 1 & 2")),
    (_R(r"HBS QUANTIFICATION|HEPATITIS B PROFILE|HBV PROFILE|HEP B PROFILE"),
     [_l("HBsAg", "", "Non-reactive", REACTIVE), _l("HBsAb (anti-HBs)", "mIU/mL", "> 10 = immune"),
      _l("HBeAg", "", "Non-reactive", REACTIVE), _l("HBeAb (anti-HBe)", "", "Non-reactive", REACTIVE),
      _l("HBcAb (anti-HBc)", "", "Non-reactive", REACTIVE)]),
    (_R(r"VIRAL LOAD"), [_l("Viral load", "IU/mL", "Not detected"), _l("Viral load (log10)", "log IU/mL", ""),
                         _l("Viral load (copies)", "copies/mL", "")]),
    (_R(r"BEAG|\bBE AG\b"), _sero("HBeAg")), (_R(r"BCAB|\bBC AB\b|CORE ANTIBOD"), _sero("HBcAb (anti-HBc)")),
    (_R(r"HBSAG|HEPATITIS B\b"), _sero("HBsAg")),
    (_R(r"\bHCV\b|HEPATITIS C|\bHEP C\b"), _sero("Anti-HCV")),
    (_R(r"HEPATITIS A\b|\bHEP A\b|\bHAV\b"), [_l("Hepatitis A IgM", "", "Non-reactive", REACTIVE),
                                             _l("Hepatitis A IgG", "", "Non-reactive", REACTIVE)]),
    (_R(r"\bVDRL\b|\bRPR\b|SYPHILIS|\bTPHA\b"), _sero("VDRL")),
    (_R(r"\bFTA\b"), _sero("FTA-ABS")),
    (_R(r"CHLAMYDIA"), _sero("Chlamydia trachomatis (NAAT)", "Not detected")),
    (_R(r"GONOR"), _sero("Neisseria gonorrhoeae", "Not detected")),
    (_R(r"\bH PYLORI\b|HELICOBACTER"), _sero("H. pylori", "Negative")),
    (_R(r"COVID|SARS"), _sero("SARS-CoV-2 antigen", "Negative")),
    (_R(r"TOXOPLASMA"), [_l("Toxoplasma IgG", "", "Non-reactive", REACTIVE), _l("Toxoplasma IgM", "", "Non-reactive", REACTIVE)]),
    (_R(r"RUBELLA IGG AND IGM|RUBELLA IGG IGM"), [_l("Rubella IgG", "IU/mL", "> 10 = immune"), _l("Rubella IgM", "", "Non-reactive", REACTIVE)]),
    (_R(r"RUBELLA IGM"), _sero("Rubella IgM")),
    (_R(r"RUBELLA"), [_l("Rubella IgG", "IU/mL", "> 10 = immune"), _l("Interpretation", "", "Immune", IMMUNE)]),
    (_R(r"MEASLES"), [_l("Measles IgG", "AU/mL", ""), _l("Interpretation", "", "Immune", IMMUNE)]),
    (_R(r"MUMPS"), [_l("Mumps IgG", "AU/mL", ""), _l("Interpretation", "", "Immune", IMMUNE)]),
    (_R(r"VARICELLA"), [_l("Varicella zoster IgG", "AU/mL", ""), _l("Interpretation", "", "Immune", IMMUNE)]),
    (_R(r"WIDAL"), [_l(n, "", "< 1/80", TITRE) for n in ("S. typhi O", "S. typhi H", "S. paratyphi AO", "S. paratyphi AH",
                                                          "S. paratyphi BO", "S. paratyphi BH")]),
    (_R(r"MANTOUX"), [_l("Induration", "mm", "< 10"), _l("Interpretation", "", "Negative", NEG)]),
    (_R(r"OCCULT BLOOD"), _sero("Faecal occult blood", "Negative")),
    (_R(r"ANTICARDIOLIPIN"), [_l("Anticardiolipin IgG", "GPL U/mL", "< 12"), _l("Anticardiolipin IgM", "MPL U/mL", "< 12"),
                              _l("Anticardiolipin IgA", "APL U/mL", "< 12")]),
    (_R(r"ANTI ?CCP"), _one("Anti-CCP antibody", "U/mL", "< 20")),
    (_R(r"ANTI ?TPO"), _one("Anti-TPO antibody", "IU/mL", "< 34")),
    (_R(r"THY?ROID ANTIBOD"), [_l("Anti-TPO antibody", "IU/mL", "< 34"), _l("Anti-thyroglobulin antibody", "IU/mL", "< 115")]),
    (_R(r"SC[LT] ?70|CENTROMERE"), [_l("Anti-Scl-70", "", "Negative", NEG), _l("Anti-centromere antibody", "", "Negative", NEG)]),
    (_R(r"LUPUS"), _sero("Lupus anticoagulant", "Negative")),
    (_R(r"\bANA\b|ANTI ?NUCLEAR"), [_l("ANA", "", "Negative", NEG), _l("Titre", "", ""), _l("Pattern", "", "")]),
    (_R(r"\bDS ?DNA\b"), _one("Anti-dsDNA", "IU/mL", "< 30")),
    (_R(r"\bASO\b|ANTISTREPTOLYSIN"), _one("ASO titre", "IU/mL", "< 200")),
    (_R(r"RHEUMATOID"), _one("Rheumatoid factor", "IU/mL", "< 14")),
    (_R(r"RHESUS ANTIBODY"), [_l("Anti-D antibody screen", "", "Negative", NEG), _l("Titre", "", "")]),
    (_R(r"QUANTIFERON|QUANTEFERON|\bIGRA\b"), _sero("TB interferon-gamma release assay", "Negative",
                                                    ["Negative", "Positive", "Indeterminate"])),
    # single analytes
    (_R(r"\bTSH\b"), [_TFT[0]]), (_R(r"FREE T3|\bFT3\b"), [_TFT[1]]), (_R(r"FREE T4|\bFT4\b"), [_TFT[2]]),
    (_R(r"TESTOSTERONE.*FREE.*TOTAL|FREE AND TOTAL"), [_l("Total testosterone", "ng/mL", "2.8 - 8.0"),
                                                       _l("Free testosterone", "pg/mL", "9 - 30")]),
    (_R(r"\bPSA\b|PROSTATE SPECIFIC"), [_l("Total PSA", "ng/mL", "0 - 4.0"), _l("Free PSA", "ng/mL", ""),
                                        _l("Free / total PSA ratio", "%", "> 25")]),
    (_R(r"\bAFP\b|ALPHA FETO"), _one("Alpha-fetoprotein (AFP)", "ng/mL", "0 - 10")),
    (_R(r"\bCEA\b|CARCINO"), _one("CEA", "ng/mL", "0 - 5")),
    (_R(r"\bCA ?125\b"), _one("CA-125", "U/mL", "0 - 35")), (_R(r"\bCA ?19 ?9\b"), _one("CA 19-9", "U/mL", "0 - 37")),
    (_R(r"FERRITIN"), _one("Ferritin", "ng/mL", "15 - 300")),
    (_R(r"ALKALINE PHOSPHATASE|\bALP\b"), _one("Alkaline phosphatase (ALP)", "U/L", "40 - 129")),
    (_R(r"\bAST\b|SGOT"), _one("AST (SGOT)", "U/L", "0 - 40")),
    (_R(r"AMYLASE"), _one("Amylase", "U/L", "28 - 100")),
    (_R(r"\bLDH\b|LACTATE DEHYDROGENASE"), _one("LDH", "U/L", "140 - 280")),
    (_R(r"AMMONIA"), _one("Ammonia", "µmol/L", "11 - 51")),
    (_R(r"ALDOSTERONE"), _one("Aldosterone", "ng/dl", "3 - 16")),
    (_R(r"ANGIOTENSIN"), _one("ACE", "U/L", "8 - 52")),
    (_R(r"ADENOSINE DEAMINASE|\bADA\b"), _one("Adenosine deaminase (ADA)", "U/L", "< 30")),
    (_R(r"GROWTH HORMONE"), _one("Growth hormone", "ng/mL", "0 - 5")),
    (_R(r"METANEPHRINE"), [_l("Metanephrine", "pg/mL", "< 65"), _l("Normetanephrine", "pg/mL", "< 196")]),
    (_R(r"BLOOD UREA|\bBUN\b"), _one("Urea", "mg/dl", "10 - 50")),
    (_R(r"URIC ACID"), _one("Uric acid", "mg/dl", "2.4 - 7.0")),
]


def _spaced(s: Optional[str]) -> str:
    return " " + re.sub(r"[^A-Z0-9]+", " ", (s or "").upper()).strip() + " "


def _norm(s: Optional[str]) -> str:
    return re.sub(r"[^A-Z0-9]", "", (s or "").upper())


# Where Hope's lines (or the keyword rule) did not match what the test asks for, these lines are used whatever Hope
# recorded (checked test by test with the lab's remark on the pregnancy test, 12 Dec 2026). Matched like RULES, first wins.
_PREGNANCY = [_l("Pregnancy test (hCG)", "", "", NEG)]      # Positive / Negative only, no figures; neither is "abnormal"
_VIRAL_LOAD = [_l("Viral load", "copies/mL", "Not detected"), _l("Viral load (log10)", "log copies/mL", "")]
_THREE_LINES = ["Negative", "Positive", "Equivocal"]
# E/U/Cr however it is written: "E/U/Cr", "EUCR", "U&E", "Serum EUCR", "Electrolytes, Urea and Creatinine" (client, 29 Dec 2026)
_EUCR_NAME = r"^ (SERUM )?(ELECTROLYTES? UREA (AND )?CREATININE|E U CR|EUCR|U E CR|UECR|U E|U AND E) $"
SET_LINES: List[Tuple[Any, List[Dict[str, Any]]]] = [
    (_R(r"PREGNANCY|\bURINE (BETA |B )?HCG\b"), _PREGNANCY),
    (_R(r"\bB?HCG\b"), [_l("Beta hCG", "mIU/mL", "< 5 (not pregnant)"),
                        _l("Interpretation", "", "", ["Not pregnant", "Pregnant", "Equivocal"])]),
    # units and lines that belonged to another test
    (_R(_EUCR_NAME),
     [_l("Sodium", "mmol/L", "135 - 150"), _l("Potassium", "mmol/L", "3.3 - 5.5"), _l("Bicarbonate", "mmol/L", "23 - 34"),
      _l("Chloride", "mmol/L", "94 - 110"), _l("Urea", "mg/dl", "5 - 20"), _l("Creatinine", "mg/dl", "0.4 - 1.6")]),
    (_R(r"^ SERUM BILIRUBIN TOTAL AND DIRECT $"), [_l("Total bilirubin", "mg/dl", "0.2 - 1.2"), _l("Direct bilirubin", "mg/dl", "0.0 - 0.3")]),
    (_R(r"LIVER FUNCTION|\bLFT\b"),
     [_l("Total bilirubin", "umol/L", "0 - 17"), _l("Direct bilirubin", "umol/L", "0.0 - 4.3"), _l("Indirect bilirubin", "umol/L", "0 - 13"),
      _l("AST (SGOT)", "U/L", "0 - 40"), _l("ALT (SGPT)", "U/L", "7 - 50"), _l("Alkaline phosphatase (ALP)", "U/L", "35 - 135"),
      _l("Gamma GT (GGT)", "U/L", "8 - 61"), _l("Total protein", "g/dl", "6.0 - 8.3"), _l("Albumin", "g/dl", "3.5 - 5.2"),
      _l("Globulin", "g/dl", "2.0 - 3.5")]),
    (_R(r"^ TOTAL PROTEIN $"), [_l("Total protein", "g/dl", "5.3 - 8.9")]),
    (_R(r"^ TRIGLYCERIDES $"), [_l("Triglycerides", "mg/dl", "30 - 210")]),
    (_R(r"^ CHOLESTEROL $"), [_l("Total cholesterol", "mmol/L", "< 5.18")]),
    (_R(r"^ SODIUM $"), [_l("Sodium", "mmol/L", "133 - 146")]),
    (_R(r"^ VITAMIN D3 $"), [_l("Vitamin D3 (25-OH)", "ng/mL", "30 - 100")]),
    (_R(r"TOTAL CALCIUM AND IONIZED"), [_l("Total calcium", "mmol/L", "2.20 - 2.55"), _l("Ionized calcium", "mmol/L", "1.06 - 1.30"),
                                        _l("Albumin", "g/L", "34 - 54")]),
    (_R(r"URINARY PROTEIN CREATININE RATIO"), [_l("Urine protein", "mg/dl", ""), _l("Urine creatinine", "mg/dl", ""),
                                               _l("Protein / creatinine ratio", "mg/mg", "< 0.2")]),
    (_R(r"HORMONAL PROFILE MALE"), [_l("Testosterone", "ng/mL", "2.5 - 10.0"), _l("LH", "mIU/mL", "1.0 - 8.0"),
                                    _l("FSH", "mIU/mL", "1.0 - 11.0"), _l("Prolactin", "ng/mL", "3.0 - 25.0")]),
    # the lab's own ranges from Hope, named and ordered as on the male profile (client, 17 Dec 2026)
    (_R(r"HORMONAL PROFILE FEMALE"), [_l("FSH", "mIU/mL", "1.0 - 9.0"), _l("LH", "mIU/mL", "0.0 - 15.0"),
                                      _l("Prolactin", "ng/mL", "5.0 - 35.0"), _l("Progesterone", "nmol/L", "16.4 - 59.02")]),
    (_R(r"MENOPAUSAL"), [_l("FSH", "mIU/mL", "1.0 - 9.0"), _l("LH", "mIU/mL", "0.0 - 15.0"), _l("Oestradiol (E2)", "pmol/L", "49 - 294")]),
    (_R(r"^ (INR|PT INR) $"), _COAG),
    (_R(r"CLOTTING PROFILE"), [_l("Prothrombin time (patient)", "secs", "8.0 - 12.0"), _l("Prothrombin time (control)", "secs", "8.0 - 12.0"),
                               _l("INR", "", "1.00 - 1.25"), _l("ISI", "", ""), _l("Prothrombin index", "%", ""),
                               _l("APTT (patient)", "secs", "27.0 - 43.0"), _l("APTT (control)", "secs", "27.0 - 43.0")]),
    (_R(r"^ WBC COUNT $"), [_l("White blood cells (WBC)", "x10^9/L", "5.0 - 10.0")]),
    (_R(r"\bOGTT\b|GLUCOSE TOLERANCE"), [_l("Fasting", "mg/dl", "90 - 126"), _l("30 minutes", "mg/dl", "116 - 136"), _l("60 minutes", "mg/dl", "96 - 122"),
                                         _l("90 minutes", "mg/dl", "86 - 108"), _l("120 minutes", "mg/dl", "< 140")]),
    (_R(r"THREE POINT|\b3 POINT"), _points("Fasting (pre-breakfast)", "Pre-lunch", "Pre-dinner")),
    (_R(r"FOUR POINT|\b4 POINT"), _points("Fasting (pre-breakfast)", "2 hrs after breakfast", "2 hrs after lunch", "2 hrs after dinner")),
    (_R(r"SIX POINT|\b6 POINT"), _points("Fasting (pre-breakfast)", "2 hrs after breakfast", "Pre-lunch", "2 hrs after lunch",
                                        "Pre-dinner", "2 hrs after dinner")),
    # answers that are a choice, not a figure
    (_R(r"WESTERN BLOT"), _sero("HIV 1 & 2 (Western blot)", "Negative", ["Negative", "Positive", "Indeterminate"])),
    (_R(r"HIV VIRAL LOAD"), _VIRAL_LOAD),
    (_R(r"(HEP(ATITIS)? B|HBV|HEP(ATITIS)? C|HCV) VIRAL LOAD"), [_l("Viral load", "IU/mL", "Not detected"), _l("Viral load (log10)", "log IU/mL", ""),
                                                                _l("Viral load (copies)", "copies/mL", "")]),
    (_R(r"HEPATITIS B PROFILE|HBV PROFILE|HEP B PROFILE"),
     [_l("HBsAg", "", "Non-reactive", REACTIVE), _l("HBsAb (anti-HBs)", "mIU/mL", "> 10 = immune"), _l("HBeAg", "", "Non-reactive", REACTIVE),
      _l("HBeAb (anti-HBe)", "", "Non-reactive", REACTIVE), _l("HBcAb (anti-HBc)", "", "Non-reactive", REACTIVE)]),
    (_R(r"ANTI HEPATITIS B|ANTI HBS\b"), [_l("HBsAb (anti-HBs) titre", "mIU/mL", "> 10 = immune"), _l("Interpretation", "", "", IMMUNE)]),
    (_R(r"\bBCAG\b|B CORE ANTIGEN"), [_l("Hepatitis B core", "", "Non-reactive", REACTIVE), _l("Core value", "S/CO", "< 1.0")]),
    (_R(r"HEPATITIS C QUANTITATIVE ANTIBODY"), [_l("Anti-HCV", "", "Non-reactive", REACTIVE), _l("Anti-HCV index", "S/CO", "< 1.0")]),
    (_R(r"CHLAMYDIA GONORR"), [_l("Chlamydia trachomatis (NAAT)", "", "Not detected", DETECTED),
                               _l("Neisseria gonorrhoeae (NAAT)", "", "Not detected", DETECTED)]),
    (_R(r"CHLAMYDIA SERUM"), [_l("Chlamydia trachomatis IgG", "", "Negative", _THREE_LINES), _l("Chlamydia trachomatis IgM", "", "Negative", _THREE_LINES)]),
    (_R(r"HERPES 1 2 PCR"), [_l("Herpes simplex type 1 (HSV-1) DNA", "", "Not detected", DETECTED),
                             _l("Herpes simplex type 2 (HSV-2) DNA", "", "Not detected", DETECTED)]),
    (_R(r"TORCH"), [_l("Toxoplasma gondii", "", "Non-reactive", REACTIVE), _l("Rubella", "IU/mL", "> 10 = immune"),
                    _l("Cytomegalovirus (CMV)", "", "Non-reactive", REACTIVE), _l("HIV 1 & 2", "", "Non-reactive", REACTIVE),
                    _l("Hepatitis B (HBsAg)", "", "Non-reactive", REACTIVE)]),
    (_R(r"AFB 3 DAYS"), [_l(f"AFB - day {d}", "", "No AFB seen", ["No AFB seen", "Scanty", "1+", "2+", "3+"]) for d in (1, 2, 3)]),
    (_R(r"ASCITIC FLUID"),
     _sec("Macroscopy", [_l("Appearance", "", "", _APPEAR)])
     + _sec("Chemistry", [_l("Fluid protein", "g/L", ""), _l("Fluid glucose", "mg/dl", "")])
     + _sec("Cell count", [_l("White cell count", "cells/mm³", "< 250"), _l("Neutrophils", "%", ""), _l("Lymphocytes", "%", ""),
                           _l("Red cell count", "cells/mm³", "")])
     + _sec("Cytology", [_l("Microscopy", "", ""), _l("Conclusion", "", "")])),
]
# Hope parameter names that are not lines of any test ("GRAND", a repeated test name)
_NOT_LINES = {"GRAND", "GRAND TOTAL", "TOTAL"}


def set_lines(test_name: str) -> Optional[List[Dict[str, Any]]]:
    s = _spaced(test_name)
    for pat, lines in SET_LINES:
        if pat.search(s):
            if lines is _PREGNANCY and re.search(r"\+|&|,|/|\bAND\b", (test_name or "").upper()):
                return None      # ordered with another test ("URINALYSIS AND PREGNANCY TEST"): _combined gives both their lines
            return [dict(x) for x in lines]
    return None


def _special(name: str) -> Optional[List[Dict[str, Any]]]:
    """Rules whose lines depend on more of the name: the CSF tests."""
    n = _spaced(name)
    if re.search(r"\bCSF\b|\bC S F\b|CEREBROSPINAL", n):
        if "GLUCOSE" in n:
            return [_l("CSF glucose", "mg/dl", "40 - 70")]
        if "PROTEIN" in n:
            return [_l("CSF protein", "mg/dl", "15 - 45")]
        return _CSF
    return None


def standard(test_name: str) -> Optional[List[Dict[str, Any]]]:
    own = set_lines(test_name)
    if own:
        return own
    n = _norm(test_name)
    for names, lines in STANDARD:
        if n in names:
            return [dict(x) for x in lines]
    sp = _special(test_name)
    if sp:
        return [dict(x) for x in sp]
    return _combined(test_name) or _rule(test_name)


def _rule(test_name: str) -> Optional[List[Dict[str, Any]]]:
    s = _spaced(test_name)
    for pat, lines in RULES:
        if pat.search(s):
            return [dict(x) for x in lines]
    return None


def _part(name: str) -> Optional[List[Dict[str, Any]]]:
    if re.search(r"PREGNANCY|HCG", name.upper()):
        return set_lines(name)
    n = _norm(name)
    for names, lines in STANDARD:
        if n in names:
            return lines
    return _special(name) or _rule(name)


def _combined(test_name: str) -> Optional[List[Dict[str, Any]]]:
    """A test that is several tests in one ("FBC/MP/ WIDAL", "MALARIA AND WIDAL", "BLOOD GROUP AND GENOTYPE"): the
    lines of each part that has a template, under the part's name - when at least two parts do."""
    name = re.sub(r"\bM\s*/?\s*C\s*/\s*S\b", "MCS", (test_name or "").upper())
    name = re.sub(r"\bE\s*/\s*U\s*/\s*CR\b", "EUCR", name)
    parts = [p.strip(" ()") for p in re.split(r"/|\+|&|,|\bAND\b", name) if p.strip(" ()")]
    if len(parts) < 2:
        return None
    out: List[Dict[str, Any]] = []
    seen: set = set()
    found = 0
    for p in parts:
        lines = _part(p)
        new = [x for x in (lines or []) if _norm(x["name"]) not in seen]
        if not new:
            continue
        found += 1
        seen.update(_norm(x["name"]) for x in new)
        head = re.sub(r"\s+", " ", p).strip().upper()
        out += [{**x, "section": x.get("section") or head} for x in new]
    return out if found >= 2 else None


def _rng(a: Dict[str, Any]) -> Optional[str]:
    r = _rng_raw(a)          # Hope wrote some ranges over several lines, with the letters \\r\\n for the line break
    return re.sub(r"(?:\s*(?:\\r\\n|[\r\n]))+\s*", "; ", r).strip("; ") if r else r


def _rng_raw(a: Dict[str, Any]) -> Optional[str]:
    if a.get("reference_range"):
        return re.sub(r"\s*<\s*/?\s*[a-zA-Z][^<>]*>\s*", " ", a["reference_range"]).strip()      # Hope typed "<br>" into some
    lo, hi = a.get("normal_low"), a.get("normal_high")
    return f"{lo:g} - {hi:g}" if isinstance(lo, (int, float)) and isinstance(hi, (int, float)) else None


def _clean_unit(u: Optional[str]) -> Optional[str]:
    return re.sub(r"\\+", "/", u) if u else u


def from_hope(conn, test_name: str, catalog_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """The parameters Hope recorded on this test's orders: those on at least a fifth of its orders (and at least two),
    in the order the lab entered them, with the latest unit and range - migration 245's rule, for one test."""
    code = None
    if catalog_id:
        c = q1(conn, "SELECT code, name FROM royan_lab_catalog WHERE id=%s", (catalog_id,))
        code = (c or {}).get("code")
    rows = q(conn, """
        WITH r AS (
            SELECT o.id AS oid, o.ordered_at, trim(x.result_data->>'parameter') AS p,
                   NULLIF(trim(x.result_data->>'uom'), '') AS u, NULLIF(trim(x.result_data->>'range'), '') AS rg,
                   row_number() OVER (PARTITION BY o.id ORDER BY x.id) AS pos
            FROM royan_lab_results x JOIN royan_lab_orders o ON o.id = x.lab_order_id
            WHERE x.external_source IS NOT NULL AND x.result_data ? 'parameter'
              AND (upper(o.test_name) = upper(%s) OR (%s::text IS NOT NULL AND 'HOPE' || o.test_code = %s))
        ), n AS (SELECT COUNT(DISTINCT oid) AS orders FROM r)
        SELECT p AS name, COUNT(DISTINCT oid) AS k, avg(pos) AS apos,
               (array_agg(u ORDER BY ordered_at DESC) FILTER (WHERE u IS NOT NULL))[1] AS unit,
               (array_agg(rg ORDER BY ordered_at DESC) FILTER (WHERE rg IS NOT NULL))[1] AS reference_range
        FROM r, n WHERE p IS NOT NULL AND length(p) > 1 AND p NOT IN ('', '.', '-')
        GROUP BY p, n.orders HAVING COUNT(DISTINCT oid) >= GREATEST(2, 0.2 * n.orders)
        ORDER BY avg(pos)""", (test_name, code, code))
    return [{"name": r["name"], "unit": _clean_unit(r["unit"]), "reference_range": r["reference_range"]} for r in rows
            if r["name"].strip().upper() not in _NOT_LINES]


def from_hope_all(conn) -> Dict[int, List[Dict[str, Any]]]:
    """from_hope for every active test in one pass: by catalogue id."""
    out: Dict[int, List[Dict[str, Any]]] = {}
    for r in q(conn, """
        WITH t AS (SELECT DISTINCT o.id AS oid, o.ordered_at, c.id AS cid FROM royan_lab_orders o
                   JOIN royan_lab_catalog c ON c.is_active AND (upper(o.test_name) = upper(c.name)) WHERE o.external_source IS NOT NULL
                   UNION SELECT o.id, o.ordered_at, c.id FROM royan_lab_orders o
                   JOIN royan_lab_catalog c ON c.is_active AND c.code = 'HOPE' || o.test_code WHERE o.external_source IS NOT NULL),
        r AS (SELECT t.cid, t.oid, t.ordered_at, trim(x.result_data->>'parameter') AS p, NULLIF(trim(x.result_data->>'uom'), '') AS u,
                     NULLIF(trim(x.result_data->>'range'), '') AS rg, row_number() OVER (PARTITION BY t.cid, t.oid ORDER BY x.id) AS pos
              FROM t JOIN royan_lab_results x ON x.lab_order_id = t.oid WHERE x.external_source IS NOT NULL AND x.result_data ? 'parameter'),
        n AS (SELECT cid, COUNT(DISTINCT oid) AS orders FROM r GROUP BY cid)
        SELECT cid, p AS name, avg(pos) AS apos,
               (array_agg(u ORDER BY ordered_at DESC) FILTER (WHERE u IS NOT NULL))[1] AS unit,
               (array_agg(rg ORDER BY ordered_at DESC) FILTER (WHERE rg IS NOT NULL))[1] AS reference_range
        FROM r JOIN n USING (cid) WHERE p IS NOT NULL AND length(p) > 1
        GROUP BY cid, p, n.orders HAVING COUNT(DISTINCT oid) >= GREATEST(2, 0.2 * n.orders) ORDER BY cid, avg(pos)"""):
        if r["name"].strip().upper() not in _NOT_LINES:
            out.setdefault(r["cid"], []).append({"name": r["name"], "unit": _clean_unit(r["unit"]), "reference_range": r["reference_range"]})
    return out


def _same(a: Optional[str], b: Optional[str]) -> bool:
    x, y = _norm(a), _norm(b)
    return bool(x and y) and (x == y or (min(len(x), len(y)) >= 3 and (x in y or y in x)))


_GENERIC = {"TIME", "TOTAL", "URINE", "SERUM", "COUNT", "CELLS", "CELL", "BLOOD", "TEST", "THE", "OF", "AND", "S", "RATIO"}


def _tokens(s: Optional[str]) -> set:
    t = re.sub(r"HEAM", "HAEM", (s or "").upper())
    return {w for w in re.findall(r"[A-Z0-9]{2,}", t) if w not in _GENERIC}


def _score(a: Optional[str], b: Optional[str]) -> float:
    """How surely two line names mean the same thing: 3 equal, 2 one inside the other, else the share of words."""
    x, y = _norm(re.sub(r"HEAM", "HAEM", (a or "").upper())), _norm(re.sub(r"HEAM", "HAEM", (b or "").upper()))
    if not x or not y:
        return 0
    if x == y:
        return 3
    if min(len(x), len(y)) >= 3 and (x in y or y in x):
        return 2
    ta, tb = _tokens(a), _tokens(b)
    return len(ta & tb) / len(ta | tb) if ta and tb else 0


def _best(name: str, pool: List[Dict[str, Any]], used: set) -> Optional[int]:
    scored = [(_score(name, h["name"]), i) for i, h in enumerate(pool) if i not in used]
    scored = [x for x in scored if x[0] > 0]
    return max(scored)[1] if scored else None


def merge(test_name: str, hope: List[Dict[str, Any]], std: List[Dict[str, Any]]) -> Tuple[str, List[Dict[str, Any]]]:
    """Hope's lines when it recorded at least as many as the standard template (taking the standard dropdowns and
    sub-headings where a line matches); else the standard lines, with Hope's unit and range where a line matches."""
    if not std:
        return "hope_history", hope
    if not hope:
        return "standard", std
    if len(hope) >= len(std):
        out = []
        for h in hope:
            s = next((x for x in std if _same(h["name"], x["name"])), None)
            d = dict(h)
            if s is None and len(hope) == len(std) == 1:
                s = std[0]
                if not _same(h["name"], test_name):        # Hope's line is called something unrelated ("BLOOD")
                    d["name"] = s["name"]
            if s:
                for k in ("options", "section"):
                    if s.get(k) and not (k == "options" and h.get("unit") and re.search(r"\d", h.get("reference_range") or "")):
                        d[k] = s[k]                   # (a line the lab measured, in a unit against a range, is typed)
                if s.get("options") and d.get("reference_range") is None:
                    d["reference_range"] = s.get("reference_range")
                if not d.get("unit") and s.get("unit"):
                    d["unit"] = s["unit"]
                if not d.get("reference_range") and s.get("reference_range"):
                    d["reference_range"] = s["reference_range"]
            out.append(d)
        return "hope_history", out
    # the fuller standard lines, each carrying the lab's own unit and range from its Hope line; then any other Hope
    # line that is a real measurement (has a unit or a range), so nothing the lab reported on Hope is lost
    out, used = [], set()
    for s in std:
        i = _best(s["name"], hope, used)
        d = dict(s)
        if i is not None:
            used.add(i)
            h = hope[i]
            if not s.get("options") and (h.get("reference_range") or h.get("unit")):
                d["unit"] = h.get("unit") or s.get("unit")
                d["reference_range"] = h.get("reference_range") or s.get("reference_range")
        out.append(d)
    out += [dict(h) for i, h in enumerate(hope) if i not in used and (h.get("unit") or h.get("reference_range"))]
    return "standard", out


def resolve(conn, test_name: str, catalog_id: Optional[int] = None, saved: bool = True, hope: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    tpl = q1(conn, """SELECT t.analytes, t.test_name FROM royan_lab_test_templates t
                      LEFT JOIN royan_lab_catalog c ON c.id = %s
                      WHERE t.is_active AND (upper(t.test_name) = upper(%s) OR (c.id IS NOT NULL AND
                            (t.catalog_id = c.id OR upper(t.test_name) = upper(c.name))))
                      ORDER BY (upper(t.test_name) = upper(%s)) DESC, t.version DESC LIMIT 1""",
             (catalog_id, test_name, test_name)) if saved else None
    std = standard(test_name) or []

    def lines(src):
        out = []
        for a in src:
            if not a.get("name"):
                continue
            d = {"name": a["name"], "unit": _clean_unit(a.get("unit")), "reference_range": _rng(a)}
            # a line the lab saved says itself whether it is chosen or typed, and its heading
            s = None if "options" in a else next((x for x in std if _same(x["name"], a["name"])), None)
            measured = a.get("unit") and re.search(r"\d", a.get("reference_range") or "")
            o = a.get("options") or (None if measured else (s or {}).get("options"))
            if o:
                d["options"] = o
            sec = a.get("section") or ("" if "section" in a else (s or {}).get("section"))
            if sec:
                d["section"] = sec
            out.append(d)
        return out

    if tpl and tpl["analytes"]:
        return {"source": "template", "locked": True, "template": tpl["test_name"], "parameters": lines(tpl["analytes"])}
    own = set_lines(test_name)
    if own:
        return {"source": "standard", "locked": True, "template": test_name, "parameters": own}
    source, chosen = merge(test_name, from_hope(conn, test_name, catalog_id) if hope is None else hope, std)
    if chosen:
        return {"source": source, "locked": True, "template": test_name, "parameters": lines(chosen)}
    return {"source": "none", "locked": False, "parameters": []}


# ── The lab's own page for the lines (12 Dec 2026) ─────────────────────────
# Ranges the lab is asked to check; the question goes away once the lab has saved that test's lines, changed or not.
_CHECK = [
    (_R(r"HBA1C|GLYCOSYLATED"), "The normal range is 1.0 - 7.0. Is that what the lab wants printed?"),
    (_R(r"\bCK MB\b|CARDIAC (PROFILE|ENZYME)"), "CK-MB is 3 - 100. Is this range right for the cartridge in use?"),
    (_R(_EUCR_NAME), "Urea is 5 - 20 here but 10 - 50 when it is ordered on its own. Which is right?"),
    (_R(r"^ BLOOD UREA $"), "Urea is 10 - 50 here but 5 - 20 in E/U/Cr. Which is right?"),
    (_R(r"THYROID FUNCTION|FREE T4"), "The FT4 range looks like the one for TOTAL T4. Free T4 is usually about 12 - 22 pmol/L."),
    (_R(r"^ VITAMIN D3 $"), "30 - 100 ng/mL is the usual range, not one from the lab. Please confirm."),
    (_R(r"^ SERUM BILIRUBIN TOTAL AND DIRECT $"), "0.2 - 1.2 and 0 - 0.3 mg/dl are the usual ranges, not ones from the lab. Please confirm."),
    (_R(r"HERPES 1 2 PCR"), "A PCR finds the virus' DNA, so the answer is Detected / Not detected. In Hope the lab recorded IgG and IgM. Which does the lab do?"),
    (_R(r"^ CHOLESTEROL FLUID $"), "150 - 250 is a range for blood. Does the lab use one for fluid?"),
]


def _check(test_name: str) -> Optional[str]:
    s = _spaced(test_name)
    return next((note for pat, note in _CHECK if pat.search(s)), None)


_SAVED = """SELECT t.id, t.test_name, t.catalog_id, t.version, t.analytes, t.created_at, t.created_by,
                   COALESCE(NULLIF(trim(st.full_name), ''), u.email) AS saved_by
            FROM royan_lab_test_templates t LEFT JOIN royan_users u ON u.id::text = t.created_by
            LEFT JOIN royan_staff st ON st.user_id = u.id WHERE t.is_active"""
_HOPE: List[Any] = [0.0, {}]      # when, and from_hope_all: what Hope recorded does not change, so it is kept for a day


def hope_lines(conn, rebuild: bool = False) -> Dict[int, List[Dict[str, Any]]]:
    """from_hope_all, kept ready in the database: it reads every Hope result ever recorded (8 seconds), and each worker
    used to do that for itself after every restart."""
    import json
    import time
    if not rebuild and _HOPE[1] and time.time() - _HOPE[0] < 86400:
        return _HOPE[1]
    r = None if rebuild else q1(conn, "SELECT value FROM royan_page_cache WHERE key='lab_hope_lines' AND built_at > now() - interval '30 days'")
    if r:
        lines = {int(k): v for k, v in r["value"].items()}
    else:
        lines = from_hope_all(conn)
        ex(conn, """INSERT INTO royan_page_cache (key, value) VALUES ('lab_hope_lines', %s::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, built_at = now()""", (json.dumps(lines, default=str),))
    _HOPE[:] = [time.time(), lines]
    return lines


# The short names the lab and the doctors use for a test whose catalogue name is written out in full: the lab searched
# "TFT" and "EUCR" on Result templates and found nothing, since the tests are "THYROID FUNCTION TEST (T3,T4 AND TSH)"
# and "ELECTROLYTES/UREA/CREATININE" (client, 29 Dec 2026). The catalogue's own abbreviation comes first.
_SHORT = [
    (_R(_EUCR_NAME), ["E/U/Cr", "EUCR", "U&E"]),
    (_R(r"THYROID FUNCTION"), ["TFT"]),
    (_R(r"LIVER FUNCTION"), ["LFT"]),
    (_R(r"RENAL FUNCTION|KIDNEY FUNCTION"), ["RFT", "KFT"]),
    (_R(r"FULL BLOOD COUNT|COMPLETE BLOOD COUNT"), ["FBC", "CBC"]),
    (_R(r"^ LIPID PROFILE"), ["Lipid"]),
    (_R(r"GLYCOSYLATED|HBA1C"), ["HbA1c"]),
    (_R(r"^ FASTING BLOOD SUGAR"), ["FBS"]),
    (_R(r"^ RANDOM BLOOD SUGAR $"), ["RBS"]),
    (_R(r"PACKED CELL VOLUME"), ["PCV"]),
    (_R(r"MALARIA PARASITE"), ["MP"]),
    (_R(r"C REACTIVE PROTEIN"), ["CRP"]),
    (_R(r"PROSTATE SPECIFIC ANTIGEN"), ["PSA"]),
    (_R(r"HIGH VAGINAL SWAB"), ["HVS"]),
    (_R(r"ENDOCERVICAL SWAB"), ["ECS"]),
    (_R(r"POST PRANDIAL"), ["2HPP"]),
    (_R(r"SERUM FREE T3"), ["FT3"]), (_R(r"SERUM FREE T4"), ["FT4"]),
]


def short_names(name: str, abbreviation: Optional[str] = None) -> List[str]:
    s = _spaced(name)
    out = [abbreviation.strip()] if abbreviation and abbreviation.strip() else []
    for pat, names in _SHORT:
        if pat.search(s):
            out += [n for n in names if _norm(n) not in {_norm(x) for x in out}]
    return out


def overview(conn) -> Dict[str, Any]:
    hope = hope_lines(conn)
    tests = q(conn, "SELECT id, name, category, code, abbreviation FROM royan_lab_catalog WHERE is_active ORDER BY name")
    saved = q(conn, _SAVED)
    by_name = {s["test_name"].upper(): s for s in saved}
    by_cat = {s["catalog_id"]: s for s in saved if s["catalog_id"]}
    out = []
    for t in tests:
        s = by_name.get(t["name"].upper()) or by_cat.get(t["id"])
        lines = resolve(conn, t["name"], t["id"], saved=bool(s), hope=hope.get(t["id"], []))["parameters"]
        out.append({**t, "also": short_names(t["name"], t.get("abbreviation")), "lines": lines, "saved_by": s and (s["saved_by"] or "the lab"), "saved_at": s and s["created_at"],
                    "check": None if s else _check(t["name"])})
    return {"tests": out, "saved": sum(1 for x in out if x["saved_at"]), "to_check": sum(1 for x in out if x["check"])}


def editor(conn, test_name: str, catalog_id: Optional[int] = None) -> Dict[str, Any]:
    s = q1(conn, _SAVED + " AND (upper(t.test_name) = upper(%s) OR t.catalog_id = %s) ORDER BY (upper(t.test_name) = upper(%s)) DESC LIMIT 1",
           (test_name, catalog_id, test_name))
    base = resolve(conn, test_name, catalog_id, saved=False)["parameters"]
    return {"test_name": test_name, "lines": resolve(conn, test_name, catalog_id)["parameters"] if s else base, "original": base,
            "saved": s and {"version": s["version"], "by": s["saved_by"] or "the lab", "at": s["created_at"]},
            "check": None if s else _check(test_name)}


# ─── A changed range reaches the results already written (client, 29 Dec 2026) ─────────────────────────────────────
# "The lab scientist changed a test's result range, but it doesn't take effect on tests that have been written and
# verified... but it should." A result keeps a copy of each line's range from the template it was entered on, so a new
# range only reached new results. Now saving the test's lines carries each line's range (and the H / L that follows from
# it) to every earlier result of that test written in Roy, verified ones too. The value, the scientist's words and the
# verification stay as they were; each result keeps the ranges it had before, with who changed them and when. Results
# brought over from Hope keep Hope's ranges.

def _abnormal(value: Any, line: Dict[str, Any], before: Optional[bool]) -> Optional[bool]:
    from src.services.result_reports import _flag
    try:
        v = float(str(value).strip())
    except (TypeError, ValueError):
        v = None
    lo, hi = line.get("normal_low"), line.get("normal_high")
    if v is not None and (lo is not None or hi is not None):
        return (lo is not None and v < lo) or (hi is not None and v > hi)
    f = _flag(value, line.get("reference_range"), None)
    if f in ("H", "L", "A"):
        return True
    if f is None and re.search(r"\d", line.get("reference_range") or "") and v is not None:
        return False                                    # a number inside a numeric range: normal now
    return before                                       # nothing to judge it by: as the scientist marked it


def apply_to_past_results(conn, test_name: str, lines: List[Dict[str, Any]], user_id: Optional[str], who: Optional[str] = None) -> Dict[str, int]:
    """Carry the test's line ranges to its results already written in Roy. Returns how many results and lines changed."""
    import datetime as _dt
    import json as _json
    by = {_norm(l.get("name")): l for l in lines if l.get("name")}
    if not by:
        return {"results": 0, "lines": 0}
    rows = q(conn, """SELECT r.id, r.result_data, r.interpretation, r.is_critical FROM royan_lab_results r
                      JOIN royan_lab_orders o ON o.id = r.lab_order_id
                      WHERE r.external_source IS NULL AND o.external_source IS NULL
                        AND upper(trim(o.test_name)) = upper(trim(%s)) AND jsonb_typeof(r.result_data -> 'analytes') = 'array'
                      FOR UPDATE OF r""", (test_name,))
    results = changed_lines = 0
    now = _dt.datetime.now(_dt.timezone.utc).isoformat()
    for r in rows:
        rd = r["result_data"] if isinstance(r["result_data"], dict) else _json.loads(r["result_data"] or "{}")
        was: Dict[str, Any] = {}
        for a in rd.get("analytes") or []:
            line = by.get(_norm(a.get("name")))
            if not line:
                continue
            new = (line.get("reference_range") or "").strip() or None
            if new is None and (line.get("normal_low") is not None or line.get("normal_high") is not None):
                lo, hi = line.get("normal_low"), line.get("normal_high")
                new = f"{lo} - {hi}" if lo is not None and hi is not None else (f">= {lo}" if lo is not None else f"<= {hi}")
            if new == ((a.get("reference_range") or "").strip() or None):
                continue
            was[a.get("name")] = a.get("reference_range")
            a["reference_range"] = new
            a["is_abnormal"] = _abnormal(a.get("observed_value"), {**line, "reference_range": new}, a.get("is_abnormal"))
            changed_lines += 1
        if not was:
            continue
        rd.setdefault("range_updates", []).append({"at": now, "by": user_id, "by_name": who, "was": was})
        interp = r["interpretation"]
        if interp in ("normal", "abnormal", None) and not r["is_critical"]:
            interp = "abnormal" if any(a.get("is_abnormal") for a in rd.get("analytes") or []) else "normal"
        ex(conn, "UPDATE royan_lab_results SET result_data = %s::jsonb, interpretation = %s WHERE id = %s",
           (_json.dumps(rd, default=str), interp, r["id"]))
        results += 1
    return {"results": results, "lines": changed_lines}
