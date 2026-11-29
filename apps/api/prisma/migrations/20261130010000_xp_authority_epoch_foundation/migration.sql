-- XP-D01 bounded shared foundation; no consolidated routes, authority writer
-- activation, permission grants or legacy financial/stock changes.
-- Deploy only with the later complete reviewed integration candidate.
BEGIN;
LOCK TABLE public.companies IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE public.xp_company_authority_epoch (
  company_id uuid PRIMARY KEY,
  epoch bigint NOT NULL DEFAULT 0,
  CONSTRAINT xp_company_authority_epoch_company_id_fkey
    FOREIGN KEY(company_id) REFERENCES public.companies(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_company_authority_epoch_nonnegative CHECK(epoch >= 0)
);
INSERT INTO public.xp_company_authority_epoch(company_id)
SELECT id FROM public.companies;

-- Provision the stable row as part of Company creation, including initially
-- inactive Companies. Never create it lazily inside an authority command.
CREATE FUNCTION public.xp_authority_epoch_provision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
  INSERT INTO public.xp_company_authority_epoch(company_id) VALUES (NEW.id);
  RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_authority_epoch_provision
AFTER INSERT ON public.companies FOR EACH ROW
EXECUTE FUNCTION public.xp_authority_epoch_provision();

CREATE FUNCTION public.xp_authority_epoch_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch cannot be removed';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.epoch <> 0 THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch must start at zero';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.epoch <> OLD.epoch + 1 THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch must advance exactly once';
  END IF;
  RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_authority_epoch_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.xp_company_authority_epoch FOR EACH ROW
EXECUTE FUNCTION public.xp_authority_epoch_guard();
CREATE TRIGGER xp_authority_epoch_no_truncate
BEFORE TRUNCATE ON public.xp_company_authority_epoch FOR EACH STATEMENT
EXECUTE FUNCTION public.xp_authority_epoch_guard();

-- These owner-defined primitives are not granted to any runtime role here.
-- Callers must establish SERIALIZABLE and take this lock as the first SQL
-- statement in the transaction; that contract and effective actor scope are
-- enforced by later integration, not by this function alone.
CREATE FUNCTION public.xp_authority_epoch_shared(cid uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE n bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'serializable' THEN
    RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='XP authority fence requires serializable';
  END IF;
  SELECT epoch INTO n FROM public.xp_company_authority_epoch WHERE company_id=cid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch missing';
  END IF;
  RETURN n;
END;
$xp$;
CREATE FUNCTION public.xp_authority_epoch_advance(cid uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE n bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'serializable' THEN
    RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='XP authority writer requires serializable';
  END IF;
  UPDATE public.xp_company_authority_epoch SET epoch=epoch+1 WHERE company_id=cid RETURNING epoch INTO n;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch missing';
  END IF;
  RETURN n;
END;
$xp$;
REVOKE ALL ON TABLE public.xp_company_authority_epoch FROM PUBLIC;
REVOKE ALL ON FUNCTION public.xp_authority_epoch_provision(), public.xp_authority_epoch_guard(), public.xp_authority_epoch_shared(uuid), public.xp_authority_epoch_advance(uuid) FROM PUBLIC;
COMMIT;
