-- Lerobbanás csak az, aminek van jele, és menet közben 10+ percig áll (incidents.ts).
-- A régi észlelések hamisak voltak: a „kimaradt” menetet többnyire levitte a busz
-- OBU nélkül, az elnémulás pedig térerő-hiány, nem hiba. Az új szabály szerinti
-- esetekben az evidence-ben ott a stallMin.
DELETE FROM incident WHERE source = 'detected' AND kind = 'missed';
DELETE FROM incident WHERE source = 'detected' AND kind = 'breakdown' AND evidence->>'stallMin' IS NULL;
