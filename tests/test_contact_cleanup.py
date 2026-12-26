from datetime import datetime, timezone

from impurity_leads.contact_cleanup import contact_fix
from impurity_leads.contacts.extract import extract_contacts_from_html

BIO = ("Dr. Abdelaziz Toumi CEO – Lupin Manufacturing Solutions Abdel is a passionate leader with a blend of "
       "scientific and commercial skills. He brings over 20 years of experience in the biotech, pharma and CDMO sectors.")


def test_headings_are_hidden_and_biographies_cut_to_the_title():
    assert contact_fix({"display_name": "Board of Directors", "title": "Board of Directors Manju D Gupta ..."}) == {"hidden_reason": "not_a_person"}
    assert contact_fix({"display_name": "Key Contacts", "title": None}) == {"hidden_reason": "not_a_person"}
    assert contact_fix({"display_name": "Dr. Abdelaziz Toumi", "title": BIO}) == {"title": "CEO – Lupin Manufacturing Solutions"}
    assert contact_fix({"display_name": "Nilesh D Gupta", "title": "Nilesh D Gupta Managing Director"}) == {"title": "Managing Director"}


def test_clean_rows_and_hidden_rows_are_left_alone():
    assert contact_fix({"display_name": "Ranjana Pathak", "title": "Chief Quality Officer"}) is None
    assert contact_fix({"display_name": "Board of Directors", "hidden_reason": "not_a_person"}) is None


def test_leadership_page_yields_people_with_short_titles():
    html = """<html><body>
    <section class="leadership"><h2>Board of Directors</h2>
      <div class="person"><h3>Nilesh D Gupta</h3><div>Nilesh D Gupta <span>Managing Director</span></div></div>
      <div class="person"><h3>Ranjana Pathak</h3><p>Chief Quality Officer</p>
        <p>Ranjana leads quality across all sites and has over 25 years of experience in quality, regulatory and manufacturing for the director of operations.</p></div>
    </section></body></html>"""
    people = {c.display_name: c.title for c in extract_contacts_from_html("https://example.com/leadership", html, "Example", datetime.now(timezone.utc))}
    assert "Board of Directors" not in people
    assert people == {"Nilesh D Gupta": "Managing Director", "Ranjana Pathak": "Chief Quality Officer"}


def test_website_links_and_slogans_are_not_people():
    for junk in ("Email alert sign-up", "Explore more", "Quality. One destination. Two paths.", "Sustainable Procurement"):
        assert contact_fix({"display_name": junk, "title": "Regulatory news"}) == {"hidden_reason": "not_a_person"}
    for person in ("A V S S Prasad", "Deep Patel", "Dr. Amit Gosar", "A. Lux", "Maria de la Cruz"):
        assert contact_fix({"display_name": person, "title": ""}) is None


def test_paper_authors_tied_to_the_wrong_company_are_hidden():
    from impurity_leads.contact_cleanup import affiliation_fix
    sun = "Sun Pharmaceutical Industries Limited"
    hidden = {"hidden_reason": "affiliation_not_company"}
    assert affiliation_fix(sun, ["Department of Neurology, The Third Affiliated Hospital of Sun Yat-sen University, Guangzhou, China."]) == hidden
    assert affiliation_fix("Westminster Pharmaceuticals LLC", ["School of Life Sciences, University of Westminster, London"]) == hidden
    assert affiliation_fix("HETERO LABS", ["Laboratory of Hetero-Organic Compounds, Faculty of Sciences of Bizerte"]) == hidden
    # Real employees stay.
    assert affiliation_fix("VIATRIS", ["Global Pharmacology and Toxicology, Viatris, Morgantown, WV, USA."]) is None
    assert affiliation_fix("Hoffmann-La Roche", ["Roche Innovation Center Philadelphia, Analytical Development"]) is None
    assert affiliation_fix("Dr. Reddy's Laboratories Limited", ["Dr Reddy's Laboratories Ltd, Bachupally, Hyderabad India Centre, J. N. T. University"]) is None
    university = ["Department of Chemistry, Yogi Vemana University"]
    assert affiliation_fix("Dr. Reddy's Laboratories Limited", university, "n@drreddys.com", "VERIFIED_PUBLIC") is None
    assert affiliation_fix("Dr. Reddy's Laboratories Limited", university, "n@drreddys.com", "ROLE_ONLY") == hidden  # a guessed email
    assert affiliation_fix(sun, []) is None


def test_same_word_different_firm_is_hidden_but_group_sites_stay():
    from impurity_leads.contact_cleanup import affiliation_fix
    assert affiliation_fix("Ascend Laboratories, LLC", ["Ascend Advanced Therapies GmbH, Fraunhoferstrasse 9b, Planegg, Germany."]) == {"hidden_reason": "affiliation_not_company"}
    assert affiliation_fix("SANDOZ", ["Lek Pharmaceuticals d.d., Sandoz Development Center Slovenia, Ljubljana; University of Ljubljana, Faculty of Pharmacy"]) is None


def test_group_sites_and_renamed_units_stay():
    from impurity_leads.contact_cleanup import affiliation_fix
    assert affiliation_fix("Takeda Pharmaceuticals U.S.A., Inc.", ["Analytical Development, Takeda Development Center Americas, Inc., Cambridge, MA"]) is None
    assert affiliation_fix("ZYDUS LIFESCIENCES", ["Zydus Cadila Healthcare Limited, Department of Analytical Research, Moraiya, India."]) is None


def test_a_place_name_is_not_the_company():
    from impurity_leads.contact_cleanup import affiliation_fix
    assert affiliation_fix("Dr. Reddy's Laboratories Limited", ["Apitoria Pharma Research Centre, Survey No: 71, Kandi Mandal, Sanga Reddy, Telangana, India."]) == {"hidden_reason": "affiliation_not_company"}
