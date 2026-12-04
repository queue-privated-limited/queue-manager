import "dotenv/config";
import { getPrisma } from "../src/lib/prisma";

async function main() {
  const prisma = getPrisma();

  const org = await prisma.organization.upsert({
    where: { slug: "rohikar-clinic" },
    update: {},
    create: {
      name: "Dr. Rohikar Clinic",
      slug: "rohikar-clinic",
    },
  });

  const providerUser = await prisma.user.upsert({
    where: { email: "provider@rohikar-clinic.example" },
    update: {},
    create: {
      name: "Dr. Rohikar",
      email: "provider@rohikar-clinic.example",
      passwordHash: "SEED_PLACEHOLDER_HASH_CHANGE_IN_QM9",
      role: "SERVICE_PROVIDER",
      isVerified: true,
    },
  });

  await prisma.serviceProviderProfile.upsert({
    where: { userId: providerUser.id },
    update: {},
    create: {
      userId: providerUser.id,
      organizationId: org.id,
      category: "Clinic",
      specialty: "General Physician",
    },
  });

  const location = await prisma.serviceLocation.upsert({
    where: { id: "seed-loc-rohikar-main" },
    update: {},
    create: {
      id: "seed-loc-rohikar-main",
      organizationId: org.id,
      name: "Andheri West OPD",
      address: "Mumbai, MH",
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      notifyThreshold: 2,
    },
  });

  const operatorUser = await prisma.user.upsert({
    where: { email: "operator@rohikar-clinic.example" },
    update: {},
    create: {
      name: "Front Desk Operator",
      email: "operator@rohikar-clinic.example",
      passwordHash: "SEED_PLACEHOLDER_HASH_CHANGE_IN_QM9",
      role: "OPERATOR",
      isVerified: true,
    },
  });

  await prisma.locationOperator.upsert({
    where: {
      locationId_userId: {
        locationId: location.id,
        userId: operatorUser.id,
      },
    },
    update: {},
    create: {
      locationId: location.id,
      userId: operatorUser.id,
      isActive: true,
    },
  });

  await prisma.user.upsert({
    where: { email: "rohit@example.com" },
    update: {},
    create: {
      name: "Rohit",
      email: "rohit@example.com",
      passwordHash: "SEED_PLACEHOLDER_HASH_CHANGE_IN_QM9",
      phone: "+919876543210",
      role: "USER",
      isVerified: true,
    },
  });

  console.log("Seeded Queue Manager demo organization, location, and roles.");
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
