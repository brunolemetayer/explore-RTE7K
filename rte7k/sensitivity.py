"""Sensibilités DC (PTDF) production -> transits, sur un snapshot RTE7000.

Les snapshots n'ont pas d'état (injections, consignes) : PyPowsybl refuse alors
de calculer. ``fill_ssh`` met des injections nulles et coupe les régulations,
ce qui suffit en courant continu puisque les PTDF ne dépendent que de la topologie
et des réactances.
"""
from __future__ import annotations

import pandas as pd
import pypowsybl.loadflow as lf
import pypowsybl.sensitivity as ps
from pypowsybl._pypowsybl import ValidationLevel


def fill_ssh(network) -> None:
    """Complète les champs d'état manquants pour atteindre le niveau STEADY_STATE_HYPOTHESIS."""
    g = network.get_generators(all_attributes=True)
    vl = network.get_voltage_levels()
    network.update_generators(id=g.index, target_p=[0.0] * len(g), target_q=[0.0] * len(g),
                              voltage_regulator_on=[False] * len(g),
                              target_v=g.voltage_level_id.map(vl.nominal_v).tolist())
    lo = network.get_loads()
    network.update_loads(id=lo.index, p0=[0.0] * len(lo), q0=[0.0] * len(lo))
    dl = network.get_dangling_lines()
    network.update_dangling_lines(id=dl.index, p0=[0.0] * len(dl), q0=[0.0] * len(dl))
    bat = network.get_batteries()
    if len(bat):
        network.update_batteries(id=bat.index, target_p=[0.0] * len(bat), target_q=[0.0] * len(bat))
    sh = network.get_shunt_compensators()
    network.update_shunt_compensators(id=sh.index, voltage_regulation_on=[False] * len(sh))
    for get, update in ((network.get_ratio_tap_changers, network.update_ratio_tap_changers),
                        (network.get_phase_tap_changers, network.update_phase_tap_changers),
                        (network.get_static_var_compensators, network.update_static_var_compensators)):
        df = get()
        update(id=df.index, regulating=[False] * len(df))
    network.set_min_validation_level(ValidationLevel.STEADY_STATE_HYPOTHESIS)


def generator_ptdf(network, generator_ids: list[str], line_ids: list[str]) -> pd.DataFrame:
    """Matrice (groupes x lignes) : MW de transit par MW produit en plus sur le groupe.

    La variation est compensée par tous les groupes connectés, au prorata de leur Pmax.
    Le signe suit l'orientation côté 1 -> côté 2 de la ligne.
    """
    analysis = ps.create_dc_analysis()
    analysis.add_branch_flow_factor_matrix(line_ids, generator_ids, "ptdf")
    params = lf.Parameters(distributed_slack=True, balance_type=lf.BalanceType.PROPORTIONAL_TO_GENERATION_P_MAX)
    return analysis.run(network, parameters=params).get_branch_flows_sensitivity_matrix("ptdf")
