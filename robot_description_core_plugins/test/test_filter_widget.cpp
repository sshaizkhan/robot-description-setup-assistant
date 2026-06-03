// Copyright (c) 2026 Shahwaz Khan
// SPDX-License-Identifier: BSD-3-Clause
//
// Headless (offscreen) Qt widget tests for FilterWidget.
//
// FilterWidget translates a set of Qt controls into a RobotFilter value object.
// Its controls are private with no setters, so the tests reach them through the
// Qt object tree (findChildren) and identify each control by its distinguishing
// properties (suffix / special-value-text / first item). This exercises the
// real getCurrentFilter() mapping and the filterChanged() signalling.
//
// FilterWidget is plain Qt + the plugin's own value structs; it has no MoveIt
// dependency, and filter_widget.cpp is compiled directly into this test so the
// executable never links the package library.
//
// Requires a QApplication; the test binary is run with QT_QPA_PLATFORM=offscreen
// (set in CMake) so no display server is needed.

#include <gtest/gtest.h>

#include <QApplication>
#include <QCheckBox>
#include <QComboBox>
#include <QDoubleSpinBox>
#include <QLineEdit>

#include "robot_description_core_plugins/filter_widget.hpp"

using robot_description::core_plugins::CategoryInfo;
using robot_description::core_plugins::FilterWidget;
using robot_description::core_plugins::RobotFilter;

namespace
{
// Find the QComboBox whose first item text matches `first_item`.
QComboBox* comboWithFirstItem(FilterWidget& w, const QString& first_item)
{
  for (QComboBox* combo : w.findChildren<QComboBox*>())
  {
    if (combo->count() > 0 && combo->itemText(0) == first_item)
      return combo;
  }
  return nullptr;
}

// Find a QDoubleSpinBox by its suffix (" kg"/" mm") and special value text
// ("Min"/"Max"), which together uniquely identify each of the four spinners.
QDoubleSpinBox* spinBox(FilterWidget& w, const QString& suffix, const QString& special)
{
  for (QDoubleSpinBox* spin : w.findChildren<QDoubleSpinBox*>())
  {
    if (spin->suffix() == suffix && spin->specialValueText() == special)
      return spin;
  }
  return nullptr;
}
}  // namespace

TEST(FilterWidgetTest, DefaultFilterIsEmpty)
{
  FilterWidget w;
  RobotFilter filter = w.getCurrentFilter();
  EXPECT_TRUE(filter.isEmpty());
}

TEST(FilterWidgetTest, SearchTextIsCaptured)
{
  FilterWidget w;
  QLineEdit* search = w.findChild<QLineEdit*>();
  ASSERT_NE(search, nullptr);
  search->setText("panda");
  EXPECT_EQ(w.getCurrentFilter().search_text, "panda");
}

TEST(FilterWidgetTest, PayloadAndReachRangesCaptured)
{
  FilterWidget w;
  QDoubleSpinBox* min_payload = spinBox(w, " kg", "Min");
  QDoubleSpinBox* max_payload = spinBox(w, " kg", "Max");
  QDoubleSpinBox* min_reach = spinBox(w, " mm", "Min");
  ASSERT_NE(min_payload, nullptr);
  ASSERT_NE(max_payload, nullptr);
  ASSERT_NE(min_reach, nullptr);

  min_payload->setValue(2.5);
  max_payload->setValue(8.0);
  min_reach->setValue(500.0);

  RobotFilter f = w.getCurrentFilter();
  ASSERT_TRUE(f.min_payload.has_value());
  EXPECT_DOUBLE_EQ(*f.min_payload, 2.5);
  ASSERT_TRUE(f.max_payload.has_value());
  EXPECT_DOUBLE_EQ(*f.max_payload, 8.0);
  ASSERT_TRUE(f.min_reach.has_value());
  EXPECT_DOUBLE_EQ(*f.min_reach, 500.0);
  // max_reach left at 0 -> not set
  EXPECT_FALSE(f.max_reach.has_value());
}

TEST(FilterWidgetTest, DegreesOfFreedomCaptured)
{
  FilterWidget w;
  QComboBox* dof = comboWithFirstItem(w, "Any");
  ASSERT_NE(dof, nullptr);
  // Items: "Any"(0), "6 DOF"(6), "7 DOF"(7) -> select index 2.
  dof->setCurrentIndex(2);
  RobotFilter f = w.getCurrentFilter();
  ASSERT_TRUE(f.degrees_of_freedom.has_value());
  EXPECT_EQ(*f.degrees_of_freedom, 7);
}

TEST(FilterWidgetTest, CollaborativeCheckboxCaptured)
{
  FilterWidget w;
  QCheckBox* collab = w.findChild<QCheckBox*>();
  ASSERT_NE(collab, nullptr);
  EXPECT_FALSE(w.getCurrentFilter().collaborative_only.has_value());
  collab->setChecked(true);
  RobotFilter f = w.getCurrentFilter();
  ASSERT_TRUE(f.collaborative_only.has_value());
  EXPECT_TRUE(*f.collaborative_only);
}

TEST(FilterWidgetTest, SetCategoriesPopulatesComboAndSelectionMapsToFilter)
{
  FilterWidget w;
  QComboBox* category = comboWithFirstItem(w, "All Categories");
  ASSERT_NE(category, nullptr);
  ASSERT_EQ(category->count(), 1);  // only "All Categories" initially

  std::vector<CategoryInfo> cats = { CategoryInfo("arm", "Robot Arm"),
                                     CategoryInfo("mobile", "Mobile Base") };
  w.setCategories(cats);
  ASSERT_EQ(category->count(), 3);  // All Categories + 2

  // Default selection (index 0 = All Categories) -> no category constraint.
  EXPECT_FALSE(w.getCurrentFilter().category.has_value());

  // Selecting the first real category maps its id into the filter.
  category->setCurrentIndex(1);
  RobotFilter f = w.getCurrentFilter();
  ASSERT_TRUE(f.category.has_value());
  EXPECT_EQ(*f.category, "arm");
}

TEST(FilterWidgetTest, SetCategoriesIsReplaceNotAppend)
{
  FilterWidget w;
  QComboBox* category = comboWithFirstItem(w, "All Categories");
  ASSERT_NE(category, nullptr);

  w.setCategories({ CategoryInfo("arm", "Robot Arm") });
  ASSERT_EQ(category->count(), 2);
  // Calling again must clear the previous extra entries (keeping "All").
  w.setCategories({ CategoryInfo("mobile", "Mobile Base") });
  EXPECT_EQ(category->count(), 2);
  EXPECT_EQ(category->itemText(1), "Mobile Base");
}

TEST(FilterWidgetTest, ClearFiltersResetsControls)
{
  FilterWidget w;
  QLineEdit* search = w.findChild<QLineEdit*>();
  QCheckBox* collab = w.findChild<QCheckBox*>();
  ASSERT_NE(search, nullptr);
  ASSERT_NE(collab, nullptr);

  search->setText("panda");
  collab->setChecked(true);
  ASSERT_FALSE(w.getCurrentFilter().isEmpty());

  w.clearFilters();
  EXPECT_TRUE(w.getCurrentFilter().isEmpty());
}

TEST(FilterWidgetTest, FilterChangedSignalEmittedOnControlChange)
{
  FilterWidget w;
  int emissions = 0;
  RobotFilter last;
  // Direct (same-thread) connection: the slot runs synchronously on emit, so
  // no custom-metatype registration is needed.
  QObject::connect(&w, &FilterWidget::filterChanged, [&](const RobotFilter& f) {
    ++emissions;
    last = f;
  });

  QCheckBox* collab = w.findChild<QCheckBox*>();
  ASSERT_NE(collab, nullptr);
  collab->setChecked(true);

  EXPECT_GE(emissions, 1);
  ASSERT_TRUE(last.collaborative_only.has_value());
  EXPECT_TRUE(*last.collaborative_only);
}

int main(int argc, char** argv)
{
  ::testing::InitGoogleTest(&argc, argv);
  QApplication app(argc, argv);
  return RUN_ALL_TESTS();
}
