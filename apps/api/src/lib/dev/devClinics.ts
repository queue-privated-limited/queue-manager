/**
 * Clinics for the development database only (QM-85): real clinics, dental clinics and small
 * hospitals in Goregaon East, Mumbai, so dev testing looks like real use. Source: OpenStreetMap
 * (amenity clinic/doctors/dentist/hospital in the area, (c) OpenStreetMap contributors, ODbL),
 * plus three clinics the owner asked for by name (Sai Prakash, Shirgaonkar, Shirvaikar). Names and addresses may be out of
 * date; specialties are a best reading of the listing. The staff accounts created for them are
 * demo accounts, not real clinic staff.
 */
export type DevClinic = {
  /** Stable key: organization slug, location id and demo account emails derive from it. */
  slug: string;
  name: string;
  address: string;
  category: "Clinic" | "Dental Clinic" | "Hospital";
  specialty: string;
};

export const DEV_CLINICS: readonly DevClinic[] = [
  { slug: "sai-prakash-clinic", name: "Sai Prakash Clinic", address: "2/109, Chaitanya, I. B. Patel Road, Opp. Universal Industrial Estate, Goregaon East, Mumbai", category: "Clinic", specialty: "Family Physician" },
  // Named by the owner, with the locality from their Justdial listings.
  { slug: "dr-milind-shirgaonkar-clinic", name: "Dr. Milind Shirgaonkar's Clinic", address: "Jay Prakash Nagar, Goregaon East, Mumbai", category: "Clinic", specialty: "Doctor" },
  { slug: "dr-s-d-shirvaikar-clinic", name: "Dr. Shirvaikar's Clinic", address: "Opp. Datta Mandir, Goregaon East, Mumbai", category: "Clinic", specialty: "Doctor" },
  { slug: "happy-solutions-clinic", name: "Happy Solutions Clinic", address: "101, Rashi Tower, Krishna Vatika Marg, Near Ryan International School, Gokuldham, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "anash-clinic", name: "Anash Clinic", address: "Nagri Niwara CHS, Gen. A.K. Vaidya Marg, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "dattatray-clinic", name: "Dattatray Clinic", address: "BMC Colony, Gen. A.K. Vaidya Marg, Dindoshi, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "dr-fulias-homoeopathic-clinic", name: "Dr. Fulia's Homoeopathic Clinic", address: "Opp. Lifeline Hospital, Near Gokuldham Temple, Dindoshi, Goregaon East, Mumbai", category: "Clinic", specialty: "Homeopath" },
  { slug: "dr-nirmal-clinic", name: "Dr. Nirmal Clinic", address: "Yashodham, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "dr-nitin-pandits-family-clinic", name: "Dr. Nitin Pandit's Family Clinic", address: "Sai Road, Gokuldham Colony, Goregaon East, Mumbai", category: "Clinic", specialty: "Family Physician" },
  { slug: "glint-clinic", name: "Glint Clinic", address: "202, Accord Towers, Near Goregaon Station, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "indira-clinic", name: "Indira Clinic", address: "Vaibhav Shopping Center, Gen. A.K. Vaidya Marg, Nagari Niwara Parishad, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "kamal-jyoti-clinic", name: "Kamal Jyoti Clinic", address: "Santosh Nagar, Municipal Colony, Sector B, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "krishna-clinic", name: "Krishna Clinic", address: "S.T. Yadav Road, Ganesh Nagar, Cama Industrial Estate, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "neetas-day-care-clinic", name: "Neeta's Day Care Clinic", address: "BMC Colony, Santosh Nagar, Sector B, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "pristine-eye-clinic", name: "Pristine Eye Clinic", address: "Chaitanya Residency, Road No. 2, Jay Prakash Nagar, Goregaon East, Mumbai", category: "Clinic", specialty: "Eye Specialist" },
  { slug: "quest-multispeciality-clinic", name: "Quest Multispeciality Clinic", address: "Gen. A.K. Vaidya Marg, Opp. Heena Gaurav Jewels, Dindoshi, Goregaon East, Mumbai", category: "Clinic", specialty: "Multispeciality" },
  { slug: "rathi-clinic", name: "Rathi Clinic", address: "Orchard Mall, Royal Palms Estate, Aarey Colony, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "shree-clinic-pandurang-wadi", name: "Shree Clinic", address: "5B, Shree Niketan, Pandurang Wadi Road No. 1, Pandurang Wadi, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "shree-clinic-santosh-nagar", name: "Shree Clinic", address: "Dindoshi BMC Colony, Santosh Nagar, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "shree-siddhivinayak-clinic", name: "Shree Siddhivinayak Clinic", address: "Film City Road, Shivdarshan Nagar, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "singh-poly-clinic", name: "Singh Poly Clinic", address: "110, A Wing, Orchard Road Mall, Royal Palms, Aarey Colony, Goregaon East, Mumbai", category: "Clinic", specialty: "Polyclinic" },
  { slug: "sparsh-poly-clinic", name: "Sparsh Poly Clinic", address: "Diamond 4, Royal Palms, Aarey Colony, Goregaon East, Mumbai", category: "Clinic", specialty: "Polyclinic" },
  { slug: "suresh-eye-clinic", name: "Suresh Eye Clinic", address: "Padmavati Nagar, Film City Road, Goregaon East, Mumbai", category: "Clinic", specialty: "Eye Specialist" },
  { slug: "upadhya-clinic", name: "Upadhya Clinic", address: "Near Sai Baba Mandir, Adarsh Nagar, Opp. Aarey Colony, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "dr-monappa-moolyas-clinic", name: "Dr. Monappa Moolya's Clinic", address: "Kharade Shopping Centre, Near Anupam Theatre, Jay Prakash Nagar, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "dr-shaila-pailoors-clinic", name: "Dr. Shaila Pailoor's Clinic", address: "Rashi Tower, Next to Ryan International School, Gokuldham Colony, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "dr-rajiv-s-tungares-clinic", name: "Dr. Rajiv S. Tungare's Clinic", address: "Gulmohar Apartment, Opp. Anupam Cinema, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "dr-sudhir-patil-sai-siddhi-clinic", name: "Dr. Sudhir Patil Sai Siddhi Clinic", address: "Municipal Colony, Gen. A.K. Vaidya Marg, Santosh Nagar, Sector B, Goregaon East, Mumbai", category: "Clinic", specialty: "General Physician" },
  { slug: "ashka-dental-clinic", name: "Ashka Dental Clinic", address: "Safalya Shopping Centre, Nagari Niwara Parishad Road, Goregaon East, Mumbai", category: "Dental Clinic", specialty: "Dentist" },
  { slug: "chawla-dental-speciality-clinic", name: "Chawla Dental Speciality Clinic", address: "Nagri Niwara CHS, Gen. A.K. Vaidya Marg, Goregaon East, Mumbai", category: "Dental Clinic", specialty: "Dentist" },
  { slug: "dental-rite-centre", name: "Dental Rite Centre", address: "Sai Road, Yashodham, Goregaon East, Mumbai", category: "Dental Clinic", specialty: "Dentist" },
  { slug: "ganesh-dental-speciality-clinic", name: "Ganesh Dental Speciality Clinic", address: "Verma Enclave, Film City Road, Opp. Wageshwari Temple, Dindoshi, Goregaon East, Mumbai", category: "Dental Clinic", specialty: "Dentist" },
  { slug: "medismile-dental-studio", name: "Medismile Dental Studio", address: "A Wing, Mohan Gokhale Road, Yashodham, Goregaon East, Mumbai", category: "Dental Clinic", specialty: "Dentist" },
  { slug: "mera-dentist", name: "Mera Dentist", address: "Royal Palms, Aarey Colony, Goregaon East, Mumbai", category: "Dental Clinic", specialty: "Dentist" },
  { slug: "west-coast-dental-clinic", name: "West Coast Dental Clinic", address: "Sai Mahal, Sai Baba Complex, Mohan Gokhale Road, Goregaon East, Mumbai", category: "Dental Clinic", specialty: "Dentist" },
  { slug: "kanchi-nursing-home", name: "Kanchi Nursing Home", address: "Rajnigandha Shopping Centre, Gokuldham, Film City Road, Goregaon East, Mumbai", category: "Hospital", specialty: "Nursing Home" },
  { slug: "shree-guru-maternity-and-childrens-nursing-home", name: "Shree Guru Maternity and Children's Nursing Home", address: "B-102/103, Aakar Apartments, Gen. A.K. Vaidya Marg, Opp. Wagheshwari Temple, Goregaon East, Mumbai", category: "Hospital", specialty: "Maternity and Paediatrics" },
  { slug: "dr-sabnis-hospital", name: "Dr. Sabnis Hospital", address: "Naikwadi Road, Churi Wadi, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
  { slug: "enclave-maternity-home", name: "Enclave Maternity Home", address: "54, Yashodham Enclave, Film City Road, Goregaon East, Mumbai", category: "Hospital", specialty: "Maternity" },
  { slug: "hospital-vedant", name: "Hospital Vedant", address: "Nagri Niwara CHS, Gen. A.K. Vaidya Marg, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
  { slug: "navjeevan-urology-and-stone-care-centre", name: "Navjeevan Urology and Stone Care Centre", address: "Arihant, Above Bhandari Co-op Bank, Near Goregaon Station, Goregaon East, Mumbai", category: "Hospital", specialty: "Urology" },
  { slug: "radha-krishna-hospital", name: "Radha Krishna Hospital", address: "D-2, Satellite Gardens 2, Film City Road, Near Hanuman Nagar, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
  { slug: "sudha-hospital-and-polyclinic", name: "Sudha Hospital and Polyclinic", address: "Ground Floor, D-Wing, Lachhiram Plaza, Gen. A.K. Vaidya Marg, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
  { slug: "trauma-hospital", name: "Trauma Hospital", address: "Sonawala Industrial Estate, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
  { slug: "tushar-maternity-and-surgical-nursing-home", name: "Tushar Maternity and Surgical Nursing Home", address: "Film City Road, Goregaon East, Mumbai", category: "Hospital", specialty: "Maternity and Surgery" },
  { slug: "vidya-hospital", name: "Vidya Hospital", address: "Shop 21, Gokuldham Market, Gen. A.K. Vaidya Marg, Film City Road, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
  { slug: "vishwa-kripa-hospital", name: "Vishwa Kripa Hospital", address: "Naikwadi, Opp. Heritage Hotel, Aarey Road, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
  { slug: "yashada-maternity-and-nursing-home", name: "Yashada Maternity and Nursing Home", address: "Aarey Road, Goregaon East, Mumbai", category: "Hospital", specialty: "Maternity" },
  { slug: "aarey-hospital", name: "Aarey Hospital", address: "Aarey Colony, Goregaon East, Mumbai", category: "Hospital", specialty: "General Hospital" },
];

/**
 * The address shown in the app. The dev site is publicly reachable and these are real businesses,
 * so every listing says it is a test listing: nobody should think they joined the clinic's queue.
 */
export const devListingAddress = (clinic: DevClinic) => `${clinic.address} (test listing, not the clinic's real queue)`;
export const devLocationId = (clinic: DevClinic) => `dev-loc-${clinic.slug}`;
export const devOwnerEmail = (clinic: DevClinic) => `owner@${clinic.slug}.example`;
export const devDeskEmail = (clinic: DevClinic) => `desk@${clinic.slug}.example`;

/**
 * A visitor account the dev seed keeps. Joining a queue needs a phone on the account (QM-205), so
 * every one has a phone, in the demo range the walk-ins use.
 */
export type DevVisitor = { name: string; email: string; phone: string };

/** One demo visitor, so joining a queue can be tested without registering. Not a real person. */
export const DEV_VISITOR: DevVisitor = { name: "Demo Visitor", email: "visitor@queue-manager-dev.example", phone: "+919800000100" };

/**
 * QM-200: the web e2e suite's own visitor (e2e/src/env.ts). The visitor journey expects no ticket
 * but its own, and testers hold tickets on the shared demo visitor, so the suite signs in as this
 * account and people and other agents don't. Same demo password: no new secret.
 */
export const DEV_E2E_VISITOR: DevVisitor = {
  name: "E2E Visitor (automated suite)",
  email: "e2e-visitor@queue-manager-dev.example",
  phone: "+919800000104",
};

/** Every visitor account the dev seed keeps. */
export const DEV_VISITORS: readonly DevVisitor[] = [DEV_VISITOR, DEV_E2E_VISITOR];

/** Demo walk-ins waiting at each clinic on a fresh day. Not real people. */
export const DEV_WALK_INS: readonly { patientName: string; phoneNumber: string }[] = [
  { patientName: "Meera (demo walk-in)", phoneNumber: "+919800000101" },
  { patientName: "Imran (demo walk-in)", phoneNumber: "+919800000102" },
  { patientName: "Kavita (demo walk-in)", phoneNumber: "+919800000103" },
];
