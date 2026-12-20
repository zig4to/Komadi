-- Uradni video kot prosojno ozadje v pregledovalniku akordov (računalnik).
-- { videoId, offset }: offset = sekunde, ki jih je video pred zaklenjenim posnetkom.
alter table songs add column if not exists backdrop_video jsonb;
