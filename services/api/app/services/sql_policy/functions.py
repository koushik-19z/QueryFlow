"""Function policy for the SQL gate.

Two layers:

1. A deny-list (names and prefixes) that is applied to EVERY function call, no
   matter how SQLGlot classified it.
2. Deny by default for anything SQLGlot does not recognise as a built-in
   (``exp.Anonymous``): such a call is allowed only when its name is in
   ``SAFE_FUNCTIONS``. Unknown names therefore never reach the database."""

from __future__ import annotations

# Exact names that are always denied.
DENIED_FUNCTIONS: frozenset[str] = frozenset(
    """
    set_config current_setting nextval setval currval lastval version
    query_to_xml query_to_xmlschema query_to_xml_and_xmlschema cursor_to_xml cursor_to_xmlschema
    table_to_xml table_to_xmlschema table_to_xml_and_xmlschema
    schema_to_xml schema_to_xmlschema schema_to_xml_and_xmlschema
    database_to_xml database_to_xmlschema database_to_xml_and_xmlschema
    xpath_table txid_current txid_current_snapshot txid_snapshot_xmin
    inet_server_addr inet_server_port inet_client_addr inet_client_port
    current_user session_user current_role current_database current_catalog current_schema current_schemas
    current_query user system_user
    has_table_privilege has_schema_privilege has_database_privilege has_column_privilege has_function_privilege
    has_any_column_privilege has_sequence_privilege has_server_privilege has_tablespace_privilege
    has_type_privilege has_foreign_data_wrapper_privilege has_language_privilege has_parameter_privilege
    obj_description col_description shobj_description to_regclass to_regproc to_regtype to_regnamespace
    to_regrole to_regoper to_regprocedure to_regoperator to_regcollation
    sleep
    """.split()
)

# Any function whose name starts with one of these is denied unless it is in
# PREFIX_EXEMPT.
DENIED_PREFIXES: tuple[str, ...] = (
    "pg_", "lo_", "dblink", "binary_upgrade", "brin_", "gin_", "gist_", "spg_", "ts_stat", "pgp_", "crypt",
    "lowrite", "loread", "adminpack",
)
PREFIX_EXEMPT: frozenset[str] = frozenset({"pg_typeof"})

# Names allowed when SQLGlot has no typed node for the call.
SAFE_FUNCTIONS: frozenset[str] = frozenset(
    """
    lower upper initcap length char_length character_length octet_length bit_length trim btrim ltrim rtrim
    lpad rpad left right substr substring replace translate reverse repeat concat concat_ws format split_part
    strpos position overlay ascii chr md5 sha224 sha256 sha384 sha512 quote_ident quote_literal quote_nullable
    to_hex encode decode starts_with string_to_array string_to_table array_to_string regexp_replace regexp_match
    regexp_matches regexp_split_to_array regexp_split_to_table regexp_count regexp_instr regexp_like regexp_substr
    normalize to_ascii unistr parse_ident similarity
    abs ceil ceiling floor round trunc sign sqrt cbrt power pow exp ln log log10 mod div pi degrees radians
    sin cos tan cot asin acos atan atan2 sinh cosh tanh random width_bucket greatest least gcd lcm factorial
    min_scale scale trim_scale erf
    now age date_part date_trunc extract make_date make_time make_timestamp make_timestamptz make_interval
    to_char to_date to_timestamp to_number clock_timestamp statement_timestamp transaction_timestamp timeofday
    isfinite justify_days justify_hours justify_interval date_bin date_add date_subtract timezone
    coalesce nullif num_nulls num_nonnulls
    count sum avg min max string_agg array_agg bool_and bool_or every bit_and bit_or bit_xor json_agg jsonb_agg
    json_object_agg jsonb_object_agg stddev stddev_pop stddev_samp variance var_pop var_samp corr covar_pop
    covar_samp regr_avgx regr_avgy regr_count regr_intercept regr_r2 regr_slope regr_sxx regr_sxy regr_syy
    percentile_cont percentile_disc mode rank dense_rank percent_rank cume_dist row_number ntile lag lead
    first_value last_value nth_value grouping any_value range_agg
    array_length array_upper array_lower array_ndims array_dims cardinality array_append array_prepend array_cat
    array_remove array_replace array_position array_positions unnest generate_series generate_subscripts
    array_fill trim_array array_sample array_shuffle
    to_json to_jsonb row_to_json array_to_json json_build_object jsonb_build_object json_build_array
    jsonb_build_array json_object jsonb_object json_extract_path json_extract_path_text jsonb_extract_path
    jsonb_extract_path_text json_array_length jsonb_array_length json_typeof jsonb_typeof json_array_elements
    jsonb_array_elements json_array_elements_text jsonb_array_elements_text json_each jsonb_each json_each_text
    jsonb_each_text json_object_keys jsonb_object_keys jsonb_pretty jsonb_set jsonb_insert jsonb_strip_nulls
    json_strip_nulls jsonb_path_exists jsonb_path_match jsonb_path_query jsonb_path_query_array
    jsonb_path_query_first
    gen_random_uuid pg_typeof to_tsvector to_tsquery plainto_tsquery phraseto_tsquery websearch_to_tsquery
    ts_rank ts_rank_cd ts_headline numnode
    lower_inc upper_inc isempty int4range int8range numrange daterange tsrange tstzrange
    text float4 float8 int2 int4 int8 numeric bool date time timestamp timestamptz interval varchar bpchar
    """.split()
)


# Object-identifier pseudo types: a cast to one of these resolves catalog objects
# by name or OID (the cast form of the to_reg*() functions above).
DENIED_TYPE_NAMES: frozenset[str] = frozenset(
    """
    regclass regrole regnamespace regproc regprocedure regoper regoperator regtype regconfig regdictionary
    regcollation
    """.split()
)

# Functions whose result differs between two evaluations of the same statement.
VOLATILE_FUNCTIONS: frozenset[str] = frozenset(
    """
    random rand setseed clock_timestamp timeofday gen_random_uuid uuid uuid_generate_v1 uuid_generate_v4
    array_sample array_shuffle
    """.split()
)

# Literal-argument caps: one call may not ask for more than this.
MAX_GENERATED_ROWS = 1_000_000
MAX_REPEAT_COUNT = 1_000_000


def deny_reason(name: str) -> str | None:
    """Reason a function name is denied by the deny-list, else None."""
    lowered = (name or "").strip().lower()
    if not lowered:
        return None
    if lowered in PREFIX_EXEMPT:
        return None
    if lowered in DENIED_FUNCTIONS:
        return f"The function {lowered}() is blocked by QueryFlow policy."
    for prefix in DENIED_PREFIXES:
        if lowered.startswith(prefix):
            return f"The function {lowered}() is blocked: server and system functions are not available."
    return None


def is_known_safe(name: str) -> bool:
    return (name or "").strip().lower() in SAFE_FUNCTIONS
