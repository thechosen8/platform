# Specification Quality Checklist: Safety and Moderation

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-17
**Feature**: [spec.md](../spec.md)

## Content Quality

- [ ] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [ ] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [ ] No implementation details leak into specification

## Notes

- The one marker, FR-028 (applicable privacy law), was decided by Mihailo on 2026-12-18: the EU's GDPR and California's CCPA. The minimum age is asked once, in 003 FR-030, decided the same day: at least 16. The launch gate in quickstart step 5 still needs the lawyer's review of the texts.
- Implementation detail, accepted on purpose: FR-030 to FR-032 and SC-001 to SC-003 name a server size (4 virtual CPUs, 8 GB), memory growth and a "primary" and "fallback runtime". These come verbatim from the reviewed plan's M6 acceptance check, which the spec must contain; the runtimes are not named in the spec. The three items above stay unchecked to make this visible.
- FR-020 says "hashed network prefix and device identifier": a privacy requirement (what may be stored), not a design choice.
- FR-016 numbers are the launch values from the architecture draft.
- Automated play (US7, FR-033 to FR-042, SC-010 to SC-014), added 2026-12-17: stated in WHAT/WHY terms, including the honest limit that it cannot be prevented completely; mechanisms (challenge library, interaction summary format, agreement computation, thresholds) are in plan and research R10. The bounds in SC-010 to SC-012 are proposals for the owner, justified under Assumptions. The capacity story was renumbered from US7 to US8.
- SC-001 and SC-002 are the M6 acceptance check; SC-003 adds the switch time from the architecture draft.
