-- Schema only. Never create an opening balance from application code.
CREATE TABLE cf_neurons_v1 (
  op TEXT PRIMARY KEY NOT NULL,
  day INTEGER NOT NULL CHECK (day >= 0),
  reserved INTEGER NOT NULL CHECK (reserved BETWEEN 0 AND 6000),
  state TEXT NOT NULL CHECK (state IN ('opening','pending','released','settled','uncertain','quota','temporary')),
  amount INTEGER CHECK (amount BETWEEN 0 AND 9007199254740991),
  closed_day INTEGER CHECK (closed_day >= day),
  CHECK ((state = 'opening' AND op = 'opening-v1' AND reserved = 0 AND amount <= 6000)
      OR (state <> 'opening' AND length(op) = 36 AND reserved > 0)),
  CHECK ((state = 'pending') = (amount IS NULL)),
  CHECK ((state = 'pending') = (closed_day IS NULL)),
  CHECK (state <> 'released' OR amount = 0),
  CHECK (state NOT IN ('settled','uncertain','temporary','quota') OR amount > 0)
) STRICT;
CREATE INDEX cf_neurons_open ON cf_neurons_v1(state, day);
CREATE INDEX cf_neurons_charges ON cf_neurons_v1(closed_day);
CREATE TRIGGER cf_neurons_no_delete BEFORE DELETE ON cf_neurons_v1
BEGIN SELECT RAISE(ABORT, 'immutable accounting history'); END;
CREATE TRIGGER cf_neurons_identity BEFORE UPDATE ON cf_neurons_v1
WHEN OLD.state = 'opening' OR NEW.op <> OLD.op OR NEW.day <> OLD.day OR NEW.reserved <> OLD.reserved
BEGIN SELECT RAISE(ABORT, 'immutable accounting identity'); END;
