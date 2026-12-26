-- Taken-apart plates are deleted now, not kept: clear the old ones (objects and parts cascade; print history keeps its runs).
DELETE FROM "plates" WHERE "status" = 'cancelled';
